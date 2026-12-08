import { describe, it, expect } from "vitest"
import type { Node as PMNode } from "prosemirror-model"
import { schema } from "../src/schema"
import { rowGroups, units } from "../src/units"
import { cutPages } from "../src/cutter"
import { runPass } from "../src/pass"
import type { MeasureCache } from "../src/pass"
import { pageGeometry, DEFAULT_MARGINS } from "../src/layout"
import type { Measurer } from "../src/measurers"
import { TABLE } from "../src/typography"
import { spansWholeGroup } from "../src/tables"
import { buildMergedDoc } from "../src/seed"

const { doc, paragraph, table, tableRow, tableCell, orderedList, listItem } = schema.nodes
const p = (s: string) => paragraph.create(null, schema.text(s))
const cell = (s: string, attrs: Record<string, unknown> | null = null) => tableCell.create(attrs, p(s))
const row = (...cells: PMNode[]) => tableRow.create(null, cells)
const grid = (...rows: PMNode[]) => table.create(null, rows)

const geometry = pageGeometry(DEFAULT_MARGINS)
const { contentH } = geometry
/** Each unit is as tall as the number in its first row's first cell. */
const fake: Measurer = { measure: (u) => ({ height: parseFloat(u.node.textContent) || 0, splitCandidates: null }), invalidate() {} }
const run = (d: PMNode, cache: MeasureCache = new WeakMap()) =>
  runPass({ doc: d, geometry, measurers: [fake], dirty: null, full: false, cache })

describe("grouping rows by merged cells", () => {
  it("leaves a table without merged cells one row per group", () => {
    expect(rowGroups(grid(row(cell("a"), cell("b")), row(cell("c"), cell("d"))))).toEqual([1, 1])
  })

  it("joins the rows a cell spans", () => {
    const t = grid(row(cell("a"), cell("b")), row(cell("c", { rowspan: 2 }), cell("d")), row(cell("e")), row(cell("f"), cell("g")))
    expect(rowGroups(t)).toEqual([1, 2, 1])
  })

  it("does not join rows for a cell merged across columns only", () => {
    expect(rowGroups(grid(row(cell("a", { colspan: 2 })), row(cell("b"), cell("c"))))).toEqual([1, 1])
  })

  it("joins overlapping spans into one group", () => {
    const t = grid(
      row(cell("a", { rowspan: 2 }), cell("b"), cell("c")),
      row(cell("d", { rowspan: 2 }), cell("e")),
      row(cell("f"), cell("g")),
      row(cell("h"), cell("i"), cell("j"))
    )
    expect(rowGroups(t)).toEqual([3, 1])
  })

  it("joins a block merged across rows and columns", () => {
    expect(rowGroups(grid(row(cell("a", { rowspan: 2, colspan: 2 }), cell("b")), row(cell("c")), row(cell("d"), cell("e"), cell("f"))))).toEqual([2, 1])
  })

  it("makes a table merged top to bottom a single group", () => {
    expect(rowGroups(grid(row(cell("a", { rowspan: 3 }), cell("b")), row(cell("c")), row(cell("d"))))).toEqual([3])
  })
})

describe("which groups Pretext answers: every merged cell spans the whole group", () => {
  const answers = (t: PMNode) => {
    let index = 0
    return rowGroups(t).map((count) => {
      const whole = spansWholeGroup(t, index, count)
      index += count
      return whole
    })
  }

  it("answers plain rows and cells merged across columns only", () => {
    expect(answers(grid(row(cell("a", { colspan: 2 })), row(cell("b"), cell("c"))))).toEqual([true, true])
  })

  it("answers a group joined by one merged cell", () => {
    const t = grid(row(cell("a"), cell("b")), row(cell("c", { rowspan: 2 }), cell("d")), row(cell("e")), row(cell("f"), cell("g")))
    expect(answers(t)).toEqual([true, true, true])
    expect(answers(grid(row(cell("a", { rowspan: 2, colspan: 2 }), cell("b")), row(cell("c")), row(cell("d"), cell("e"), cell("f"))))).toEqual([true, true])
  })

  it("answers merged cells over the same rows, with or without a row that has no cell of its own", () => {
    expect(answers(grid(row(cell("a", { rowspan: 2 }), cell("b", { rowspan: 2 }), cell("c")), row(cell("d"))))).toEqual([true])
    expect(answers(grid(row(cell("a", { rowspan: 2 }), cell("b", { rowspan: 2 })), row(), row(cell("c"), cell("d"))))).toEqual([true, true])
  })

  it("declines partly overlapping merged cells", () => {
    const t = grid(
      row(cell("a", { rowspan: 2 }), cell("b"), cell("c")),
      row(cell("d", { rowspan: 2 }), cell("e")),
      row(cell("f"), cell("g")),
      row(cell("h"), cell("i"), cell("j"))
    )
    expect(answers(t)).toEqual([false, true])
  })

  it("declines one merged cell inside another: the result depends on which the browser sizes first", () => {
    const t = grid(row(cell("a", { rowspan: 3 }), cell("b", { rowspan: 2 }), cell("c")), row(cell("d")), row(cell("e"), cell("f")))
    expect(answers(t)).toEqual([false])
  })

  it("declines two merged cells one after the other under a third", () => {
    const t = grid(row(cell("a", { rowspan: 4 }), cell("b", { rowspan: 2 })), row(), row(cell("c", { rowspan: 2 })), row())
    expect(answers(t)).toEqual([false])
  })
})

describe("units for a table with merged cells", () => {
  const t = grid(row(cell("a"), cell("b")), row(cell("c", { rowspan: 2 }), cell("d")), row(cell("e")), row(cell("f"), cell("g")))
  const d = doc.create(null, [p("x"), t, p("y")])
  const u = units(d).filter((x) => x.row)

  it("is one atomic unit per group, covering all of the group's rows", () => {
    expect(u.map((x) => [x.row!.index, x.row!.count, x.kind])).toEqual([[0, 1, "atomic"], [1, 2, "atomic"], [3, 1, "atomic"]])
    expect(u[1].node).toBe(t.child(1))
    expect(u[1].end).toBe(u[2].at)
    expect(u[1].end - u[1].at).toBe(t.child(1).nodeSize + t.child(2).nodeSize)
    expect(u[2].end).toBe(3 + t.nodeSize)
  })

  it("gives the top border to the first group and the tail to the last", () => {
    expect(u.map((x) => x.extra)).toEqual([TABLE.border, 0, TABLE.tail])
    const whole = units(doc.create(null, [grid(row(cell("a", { rowspan: 2 }), cell("b")), row(cell("c")))]))
    expect(whole.map((x) => x.extra)).toEqual([TABLE.border + TABLE.tail])
  })
})

describe("paginating a table with merged cells", () => {
  // Groups: [767], [100 + its second row], [100], [100].
  const t = grid(
    row(cell("767"), cell("x")),
    row(cell("100", { rowspan: 2 }), cell("x")),
    row(cell("x")),
    row(cell("100"), cell("x")),
    row(cell("100"), cell("x"))
  )
  const d = doc.create(null, [t])
  const { layout } = run(d)
  const u = units(d)

  it("breaks only between groups, never between the rows a cell spans", () => {
    // 768 + 100 = 868, then 100 more does not fit in 931.
    expect(layout.breaks).toEqual([{ pos: u[2].pos, remaining: contentH - 868 }])
    const inside = u[1].at + t.child(1).nodeSize
    expect(layout.breaks.some((b) => b.pos === inside)).toBe(false)
  })

  it("moves a group that does not fit whole to the next page", () => {
    const tight = doc.create(null, [grid(row(cell("867"), cell("x")), row(cell("100", { rowspan: 2 }), cell("x")), row(cell("x")))])
    const groups = units(tight)
    expect(run(tight).layout.breaks.map((b) => b.pos)).toEqual([groups[1].pos])
  })

  it("gives a group taller than a page a page to itself", () => {
    const big = doc.create(null, [p("100"), grid(row(cell("1000", { rowspan: 2 }), cell("x")), row(cell("x")), row(cell("50"), cell("x")))])
    const pass = run(big).layout
    const g = units(big)
    expect(pass.breaks.map((b) => b.pos)).toEqual([g[1].pos, g[2].pos])
    expect(pass.pages[1].fill).toBe(1000 + TABLE.border)
  })

  it("cuts into tables that each hold whole groups", () => {
    const pages = cutPages(d, layout.breaks)
    expect(pages.map((pg) => pg.map((x) => x.node.childCount))).toEqual([[3], [2]])
    expect(pages[1][0].continuation).toBe(1)
  })

  it("keeps groups together inside a list item", () => {
    const inList = doc.create(null, [orderedList.create(null, [listItem.create(null, [p("700"), t])])])
    const g = units(inList).filter((x) => x.row)
    expect(g.map((x) => [x.row!.count, x.inset])).toEqual([[1, 24], [2, 24], [1, 24], [1, 24]])
  })
})

describe("caching a group of merged rows", () => {
  it("re-measures the group when a later row of it changes", () => {
    const first = row(cell("100", { rowspan: 2 }), cell("x"))
    const before = doc.create(null, [grid(first, row(cell("x")))])
    const after = doc.create(null, [grid(first, row(cell("changed")))])
    const cache: MeasureCache = new WeakMap()
    expect(run(before, cache).measured).toBe(1)
    expect(run(before, cache).measured).toBe(0)
    expect(run(after, cache).measured).toBe(1)
  })
})

describe("the merged-cells sample", () => {
  const d = buildMergedDoc()
  it("has groups of one, two, three and four rows", () => {
    const counts = new Set(units(d).filter((u) => u.row).map((u) => u.row!.count))
    expect([...counts].sort()).toEqual([1, 2, 3, 4])
  })

  it("Pretext declines the nested and the overlapping groups, and only those", () => {
    const declined: Record<string, number> = {}
    let title = ""
    for (const u of units(d)) {
      if (u.node.type.name === "heading") title = u.node.textContent
      if (u.row && !spansWholeGroup(u.row.table, u.row.index, u.row.count)) declined[title] = (declined[title] ?? 0) + 1
    }
    expect(declined).toEqual({ "One merged cell inside another": 1, "Overlapping merged cells": 3 })
  })
})
