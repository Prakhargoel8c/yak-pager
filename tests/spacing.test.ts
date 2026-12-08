/** Block spacing as collapsing margins: in the solver, the pass and the units. Rendering is in tests/pretext-compare.mjs. */
import { describe, it, expect } from "vitest"
import type { Node as PMNode } from "prosemirror-model"
import { schema } from "../src/schema"
import { solve, BAND } from "../src/solver"
import { runPass } from "../src/pass"
import type { MeasureCache } from "../src/pass"
import { pageGeometry, DEFAULT_MARGINS } from "../src/layout"
import type { Measurer } from "../src/measurers"
import { HEADINGS, PARAGRAPH, TABLE } from "../src/typography"
import { units } from "../src/units"

const PAGE = 864
const { doc, paragraph, heading, bulletList, listItem, table, tableRow, tableCell, horizontal_rule } = schema.nodes
const p = (s: string, attrs: Record<string, unknown> | null = null) => paragraph.create(attrs, schema.text(s))
const h2 = (s: string) => heading.create({ level: 2 }, schema.text(s))
const li = (...blocks: PMNode[]) => listItem.create(null, blocks)
const ul = (...items: PMNode[]) => bulletList.create(null, items)
const grid = (...rows: string[]) => table.create(null, rows.map((s) => tableRow.create(null, tableCell.create(null, p(s)))))

describe("solve: space between two blocks", () => {
  const fill = (after: number, before: number) =>
    solve([{ pos: 0, height: 100, after }, { pos: 10, height: 100, before }], PAGE).fills[0]

  it("is the larger of the first's after and the second's before, not the sum", () => {
    expect(fill(10, 16)).toBe(216)
    expect(fill(30, 16)).toBe(230)
  })

  it("is that space once when they are equal", () => {
    expect(fill(12, 12)).toBe(212)
  })

  it("is the other when one is zero, and nothing when both are", () => {
    expect(fill(0, 16)).toBe(216)
    expect(fill(10, 0)).toBe(210)
    expect(fill(0, 0)).toBe(200)
  })

  it("leaves a block without margins as it was", () => {
    expect(solve([{ pos: 0, height: 100 }, { pos: 10, height: 100, before: 8 }, { pos: 20, height: 100 }], PAGE).fills).toEqual([308])
  })
})

describe("solve: space at a page boundary", () => {
  it("page 1's first block keeps its space before; the first block after a break has none", () => {
    const r = solve([{ pos: 0, height: 800, before: 18, after: 40 }, { pos: 10, height: 100, before: 16, after: 10 }], PAGE)
    expect(r.breaks).toEqual([{ pos: 10, remaining: PAGE - 818 }])
    expect(r.fills).toEqual([818, 100])
    expect(r.pageStarts).toEqual([0, PAGE + BAND])
  })

  it("only the first block after a break loses its space before", () => {
    const r = solve([{ pos: 0, height: 860 }, { pos: 10, height: 100, before: 16, after: 10 }, { pos: 20, height: 100, before: 24 }], PAGE)
    expect(r.fills).toEqual([860, 100 + 24 + 100])
  })

  it("a block gets its space before back when the break moves above it", () => {
    const tail = [{ pos: 10, height: 100, before: 16 }, { pos: 20, height: 100, before: 24 }]
    const first = solve([{ pos: 0, height: 700 }, ...tail], PAGE)
    expect(first.breaks.map((b) => b.pos)).toEqual([20])
    expect(first.fills).toEqual([816, 100])
    const grown = solve([{ pos: 0, height: 800 }, ...tail], PAGE)
    expect(grown.breaks.map((b) => b.pos)).toEqual([10])
    expect(grown.fills).toEqual([800, 100 + 24 + 100])
  })

  it("every page after a break opens without space before, an oversized block's too", () => {
    const r = solve([{ pos: 0, height: 100 }, { pos: 10, height: 900, before: 30 }, { pos: 20, height: 100, before: 30 }], PAGE)
    expect(r.breaks.map((b) => b.pos)).toEqual([10, 20])
    expect(r.fills).toEqual([100, 900, 100])
    expect(r.pageStarts).toEqual([0, PAGE + BAND, PAGE + BAND + 900 + BAND])
  })

  it("does not carry the last block's space after over the break", () => {
    const r = solve([{ pos: 0, height: 800, after: 40 }, { pos: 10, height: 100, before: 16 }, { pos: 20, height: 100, before: 4 }], PAGE)
    expect(r.fills).toEqual([800, 100 + 4 + 100])
  })

  it("counts the collapsed space when deciding whether the next block fits", () => {
    const fits = solve([{ pos: 0, height: 754, after: 10 }, { pos: 10, height: 100, before: 6 }], PAGE)
    expect(fits.breaks).toEqual([])
    expect(fits.fills).toEqual([864])
    const over = solve([{ pos: 0, height: 754, after: 10 }, { pos: 10, height: 100, before: 11 }], PAGE)
    expect(over.breaks).toEqual([{ pos: 10, remaining: 110 }])
  })

  it("a trailing space after never breaks a page", () => {
    const r = solve([{ pos: 0, height: 432, after: 10 }, { pos: 10, height: 422, after: 500 }], PAGE)
    expect(r.breaks).toEqual([])
    expect(r.fills).toEqual([864])
  })

  it("a trailing space after does not move the next page: the gap starts at the block's box", () => {
    const tight = solve([{ pos: 0, height: 860, after: 30 }, { pos: 10, height: 100 }], PAGE)
    const none = solve([{ pos: 0, height: 860 }, { pos: 10, height: 100 }], PAGE)
    expect(tight).toEqual(none)
    expect(tight.breaks).toEqual([{ pos: 10, remaining: 4 }])
    expect(tight.pageStarts).toEqual([0, PAGE + BAND])
  })

  it("after a forced break the next block has no space before either", () => {
    const r = solve([{ pos: 0, height: 100, after: 10 }, { pos: 10, height: 17 }, { pos: 20, height: 100, before: 16 }], PAGE, [10])
    expect(r.breaks).toEqual([{ pos: 20, remaining: PAGE - 127 }])
    expect(r.fills).toEqual([127, 100])
  })

  it("a split keeps the space before with the first lines only", () => {
    const splits = [{ pos: 13, height: 20 }, { pos: 16, height: 40 }, { pos: 19, height: 60 }]
    const r = solve([{ pos: 0, height: 800, after: 10 }, { pos: 10, height: 80, before: 24, after: 10, splits }, { pos: 30, height: 50, before: 6 }], PAGE)
    // 800 + 24 = 824: two lines (40) fit in the 40 left, the rest opens page 2 with no space above.
    expect(r.breaks).toEqual([{ pos: 16, remaining: 0 }])
    expect(r.fills).toEqual([864, 40 + 10 + 50])
  })

  it("a block that only fits without its space before moves whole", () => {
    const r = solve([{ pos: 0, height: 800 }, { pos: 10, height: 60, before: 24 }], PAGE)
    expect(r.breaks).toEqual([{ pos: 10, remaining: 64 }])
    expect(r.fills).toEqual([800, 60])
  })
})

describe("units: block spacing", () => {
  it("carry the block style's margins, a node's own over them, and none for rules and rows", () => {
    const d = doc.create(null, [h2("t"), p("a"), p("b", { spaceBefore: 24, spaceAfter: 0 }), horizontal_rule.create(), grid("r1", "r2")])
    expect(units(d).map((u) => [u.before, u.after])).toEqual([
      [HEADINGS[2].before, HEADINGS[2].after],
      [PARAGRAPH.before, PARAGRAPH.after],
      [24, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ])
  })

  it("are the block's own inside a list: lists and items add none", () => {
    const d = doc.create(null, [ul(li(p("a", { spaceBefore: 6 }), ul(li(p("b", { spaceAfter: 30 })))), li(h2("c")))])
    expect(units(d).map((u) => [u.before, u.after])).toEqual([[6, PARAGRAPH.after], [0, 30], [HEADINGS[2].before, HEADINGS[2].after]])
  })
})

describe("runPass: block spacing", () => {
  const geometry = pageGeometry(DEFAULT_MARGINS)
  const run = (d: PMNode, heights: Record<string, number>, cache: MeasureCache = new WeakMap(), dirty: { from: number; to: number } | null = null) => {
    const calls: string[] = []
    const fake: Measurer = { measure: (u) => (calls.push(u.node.textContent), { height: heights[u.node.textContent] ?? 0, splitCandidates: null }), invalidate() {} }
    return { ...runPass({ doc: d, geometry, measurers: [fake], dirty, full: false, cache }), calls }
  }

  it("stacks measured boxes with collapsed margins between them", () => {
    const d = doc.create(null, [h2("t"), p("a"), h2("u"), p("b")])
    const { layout } = run(d, { t: 30, a: 100, u: 30, b: 100 })
    // 16 + 30, max(8, 0) + 100, max(10, 16) + 30, max(8, 0) + 100; the last 10 is dropped.
    expect(layout.pages[0].fill).toBe(16 + 30 + 8 + 100 + 16 + 30 + 8 + 100)
  })

  it("caches the box alone: a block's new spacing re-measures only that block", () => {
    const [a, b, c] = [p("a"), p("b"), p("c")]
    const cache: MeasureCache = new WeakMap()
    const first = run(doc.create(null, [a, b, c]), { a: 100, b: 100, c: 100 }, cache)
    expect(first.measured).toBe(3)
    expect(first.layout.pages[0].fill).toBe(320)
    expect([a, b, c].map((n) => cache.get(n)!.height)).toEqual([100, 100, 100])

    const spaced = p("b", { spaceBefore: 24, spaceAfter: 30 })
    const second = run(doc.create(null, [a, spaced, c]), { a: 100, b: 100, c: 100 }, cache, { from: 3, to: 6 })
    expect(second.calls).toEqual(["b"])
    expect(second.layout.pages[0].fill).toBe(100 + 24 + 100 + 30 + 100)
    expect(cache.get(a)!.height).toBe(100)
    expect(cache.get(c)!.height).toBe(100)
  })

  it("a neighbour that grows changes nothing a block has cached", () => {
    const [a, c] = [p("a"), p("c")]
    const cache: MeasureCache = new WeakMap()
    run(doc.create(null, [a, p("b"), c]), { a: 100, b: 100, c: 100 }, cache)
    const [ma, mc] = [cache.get(a), cache.get(c)]
    const second = run(doc.create(null, [a, p("b, longer", { spaceAfter: 0 }), c]), { a: 100, "b, longer": 300, c: 100 }, cache, { from: 3, to: 13 })
    expect(second.calls).toEqual(["b, longer"])
    expect(cache.get(a)).toBe(ma)
    expect(cache.get(c)).toBe(mc)
    expect(second.layout.pages[0].fill).toBe(100 + 10 + 300 + 0 + 100)
  })

  it("around a list: the margins collapse through the list and its items", () => {
    const d = doc.create(null, [p("intro", { spaceAfter: 20 }), ul(li(p("one"), ul(li(p("deep", { spaceBefore: 14 })))), li(p("two", { spaceAfter: 4 }))), h2("next")])
    const { layout } = run(d, { intro: 100, one: 24, deep: 24, two: 24, next: 30 })
    // intro, 20 | one, max(10, 14) | deep, 10 | two, max(4, 16) | next
    expect(layout.pages[0].fill).toBe(100 + 20 + 24 + 14 + 24 + 10 + 24 + 16 + 30)
  })

  it("a break between two items drops the first's space after and the second's space before", () => {
    const d = doc.create(null, [p("intro"), ul(li(p("one", { spaceAfter: 40 })), li(p("two", { spaceBefore: 12 })))])
    const { layout } = run(d, { intro: 867, one: 54, two: 24 })
    const two = units(d)[2]
    expect(layout.breaks).toEqual([{ pos: two.pos, remaining: 0 }])
    expect(layout.pages.map((pg) => pg.fill)).toEqual([931, 24])
  })

  it("a break before a nested list drops its first paragraph's space before, and only that", () => {
    const d = doc.create(null, [p("intro"), ul(li(p("one"), ul(li(p("deep", { spaceBefore: 30 }), p("more", { spaceBefore: 20 })))))])
    const { layout } = run(d, { intro: 867, one: 24, deep: 24, more: 24 })
    // 867 + 10 + 24 = 901 of 931; "deep" with its 30 above does not fit and opens page 2 at the nested list.
    const deep = units(d)[2]
    expect(d.nodeAt(deep.pos)!.type).toBe(bulletList)
    expect(layout.breaks).toEqual([{ pos: deep.pos, remaining: 30 }])
    expect(layout.pages[1].fill).toBe(24 + 20 + 24)
  })

  it("a heading that opens a page after a break sits at its top", () => {
    const d = doc.create(null, [p("intro"), h2("title"), p("body")])
    const { layout } = run(d, { intro: 917, title: 30, body: 24 })
    expect(layout.breaks).toEqual([{ pos: units(d)[1].pos, remaining: 14 }])
    expect(layout.pages[1].fill).toBe(30 + HEADINGS[2].after + 24)
  })

  it("around a table: its border and tail are in its rows, its neighbours' margins beside them", () => {
    const d = doc.create(null, [p("intro"), grid("r1", "r2"), h2("next")])
    const { layout } = run(d, { intro: 100, r1: 40, r2: 40, next: 30 })
    expect(layout.pages[0].fill).toBe(100 + PARAGRAPH.after + (TABLE.border + 40) + (40 + TABLE.tail) + HEADINGS[2].before + 30)
  })

  it("a break between two rows leaves no space on either side", () => {
    const d = doc.create(null, [p("intro"), grid("r1", "r2"), p("after")])
    const { layout } = run(d, { intro: 867, r1: 40, r2: 40, after: 24 })
    // 867 + 10 + (1 + 40) = 918; r2 with the tail (50) does not fit in 931.
    expect(layout.breaks).toEqual([{ pos: units(d)[2].pos, remaining: 931 - 918 }])
    expect(layout.pages[1].fill).toBe(40 + TABLE.tail + 24)
  })
})
