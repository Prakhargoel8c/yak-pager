/** Line height, block spacing, marks, inline atoms and table alignment at the schema, style and command level; rendering is in tests/pretext-compare.mjs. */
import { describe, it, expect } from "vitest"
import { EditorState, TextSelection } from "prosemirror-state"
import type { Command } from "prosemirror-state"
import type { Node as PMNode } from "prosemirror-model"
import { schema } from "../src/schema"
import { buildFormatDoc } from "../src/seed"
import { insertAtom, setBlockAttr } from "../src/toolbar"
import { setTableAlign, tableToDOM } from "../src/tables"
import { HEADINGS, PARAGRAPH, blockStyle, cellBlockStyle, typographyCSS } from "../src/typography"
import { units } from "../src/units"
import { cutPages } from "../src/cutter"

const { doc, paragraph, heading, table, tableRow, tableCell, citation, templateVariable } = schema.nodes
const p = (attrs: Record<string, unknown> | null, ...content: (string | PMNode)[]) =>
  paragraph.create(attrs, content.map((c) => (typeof c === "string" ? schema.text(c) : c)))
const styleOf = (node: PMNode) => ((node.type.spec.toDOM!(node) as unknown as [string, { style?: string }])[1].style ?? "")

function run(cmd: Command, state: EditorState): EditorState {
  let next = state
  cmd(state, (tr) => {
    next = state.apply(tr)
  })
  return next
}

describe("line height and block spacing", () => {
  it("default to the block style, and render no style attribute", () => {
    expect(blockStyle(p(null, "a"))).toBe(PARAGRAPH)
    expect(styleOf(p(null, "a"))).toBe("")
  })

  it("override the block style's line height and margins", () => {
    const node = p({ lineHeight: 2, spaceBefore: 24, spaceAfter: 0 }, "a")
    expect(blockStyle(node)).toEqual({ ...PARAGRAPH, lineHeight: 2, before: 24, after: 0 })
    expect(styleOf(node)).toBe("line-height: 2; margin-top: 24px; margin-bottom: 0px")
  })

  it("apply to headings, beside alignment", () => {
    const node = heading.create({ level: 2, align: "center", lineHeight: 1, spaceAfter: 30 }, schema.text("a"))
    expect(blockStyle(node)).toEqual({ ...HEADINGS[2], lineHeight: 1, after: 30 })
    expect(styleOf(node)).toBe("text-align: center; line-height: 1; margin-bottom: 30px")
  })

  it("inside a table cell, spacing is none unless the block sets its own", () => {
    expect(cellBlockStyle(p(null, "a"), false)).toMatchObject({ before: 0, after: 0, lineHeight: PARAGRAPH.lineHeight })
    expect(cellBlockStyle(p({ spaceBefore: 6, lineHeight: 2 }, "a"), false)).toMatchObject({ before: 6, after: 0, lineHeight: 2 })
  })

  it("setBlockAttr sets every block in the selection and keeps its type", () => {
    const d = doc.create(null, [heading.create({ level: 1 }, schema.text("title")), p(null, "one"), p(null, "two")])
    const state = EditorState.create({ doc: d, selection: TextSelection.create(d, 2, d.content.size - 6) })
    const next = run(setBlockAttr("lineHeight", 2), state).doc
    expect([next.child(0).type.name, next.child(0).attrs.lineHeight]).toEqual(["heading", 2])
    expect(next.child(1).attrs.lineHeight).toBe(2)
    expect(next.child(2).attrs.lineHeight).toBeNull()
    expect(run(setBlockAttr("spaceBefore", null), state).doc.eq(d)).toBe(true)
  })

  it("a block with its own line height is still one splittable unit", () => {
    const d = doc.create(null, [p({ lineHeight: 2, spaceBefore: 12 }, "a")])
    expect(units(d).map((u) => u.kind)).toEqual(["splittable"])
  })
})

describe("underline, highlight and colour", () => {
  it("are marks, and survive serialization", () => {
    const { underline, highlight, textColor } = schema.marks
    const node = p(null, schema.text("a", [underline.create(), highlight.create({ color: "#b5f5c8" }), textColor.create({ color: "#c5221f" })]))
    const back = schema.nodeFromJSON(node.toJSON())
    expect(back.eq(node)).toBe(true)
    expect(back.firstChild!.marks.map((m) => m.type.name).sort()).toEqual(["highlight", "textColor", "underline"])
  })

  it("the stylesheet keeps a highlight from resetting the text colour", () => {
    expect(typographyCSS(".s", "serif")).toContain(".s mark { color: inherit; }")
  })
})

describe("inline atoms", () => {
  const d = doc.create(null, [p(null, "see ", citation.create({ text: "A v. B, (2020) 1 SCC 1" }), " and ", templateVariable.create({ name: "case_number" }), " end")])

  it("a citation and a template variable are one position each", () => {
    expect(citation.create({ text: "long text" }).nodeSize).toBe(1)
    expect(templateVariable.create({ name: "x" }).nodeSize).toBe(1)
    expect(d.firstChild!.content.size).toBe("see ".length + 1 + " and ".length + 1 + " end".length)
  })

  it("render their text inside a marked span", () => {
    expect(citation.spec.toDOM!(citation.create({ text: "A v. B" }))).toEqual(["span", { class: "citation", "data-atom": "" }, "A v. B"])
    expect(templateVariable.spec.toDOM!(templateVariable.create({ name: "x" }))).toEqual([
      "span",
      { "data-type": "templateVariable", "data-name": "x", "data-atom": "" },
      "x",
    ])
  })

  it("leave their paragraph a splittable unit", () => {
    expect(units(d).map((u) => u.kind)).toEqual(["splittable"])
  })

  it("insertAtom places one at the cursor, carrying the marks there", () => {
    const strong = schema.marks.strong.create()
    const start = doc.create(null, [p(null, schema.text("bold", [strong]))])
    const state = EditorState.create({ doc: start, selection: TextSelection.create(start, 3) })
    const para = run(insertAtom("citation", { text: "A v. B" }), state).doc.firstChild!
    expect(para.child(1).type).toBe(citation)
    expect(para.child(1).marks).toEqual([strong])
    expect(para.textContent).toBe("bold")
  })

  it("a page cut before an atom keeps it whole on the next page", () => {
    const pages = cutPages(d, [{ pos: 5, remaining: 0 }])
    expect(pages[0][0].node.childCount).toBe(1)
    expect(pages[1][0].node.firstChild!.type).toBe(citation)
  })
})

describe("citations in the formatting seed", () => {
  const seen = new Set<string>()
  let longest = 0
  const seed = buildFormatDoc()
  seed.descendants((node, pos) => {
    if (node.type !== citation) return
    longest = Math.max(longest, (node.attrs.text as string).length)
    const marks = node.marks.map((mk) => mk.type.name)
    if (marks.includes("strong") && marks.includes("fontSize")) seen.add("bold and sized")
    seen.add(seed.resolve(pos).node(-1).type.name)
  })

  it("sit in the document, a list item and a table cell", () => {
    for (const want of ["doc", "listItem", "tableCell"]) expect(seen, want).toContain(want)
  })

  it("include one in bold at a larger size, and one longer than a line", () => {
    expect(seen).toContain("bold and sized")
    expect(longest).toBeGreaterThan(200)
  })
})

describe("table alignment", () => {
  const cell = () => tableCell.create(null, p(null, "a"))
  const grid = (attrs: Record<string, unknown> | null = null) => table.create(attrs, [tableRow.create(null, [cell(), cell()])])

  it("defaults to left and renders on the wrapper", () => {
    expect(grid().attrs.align).toBe("left")
    expect((tableToDOM(grid({ align: "center" })) as unknown as [string, Record<string, string>])[1]).toEqual({ class: "tableWrapper", "data-align": "center" })
  })

  it("setTableAlign sets it on the table around the cursor, and nowhere else", () => {
    const d = doc.create(null, [p(null, "before"), grid()])
    const inCell = EditorState.create({ doc: d, selection: TextSelection.create(d, 12) })
    expect(run(setTableAlign("right"), inCell).doc.child(1).attrs.align).toBe("right")
    const outside = EditorState.create({ doc: d, selection: TextSelection.create(d, 2) })
    expect(setTableAlign("right")(outside)).toBe(false)
  })

  it("never changes how a table is placed", () => {
    const at = (align: string) => units(doc.create(null, [grid({ align })])).map((u) => [u.kind, u.pos, u.extra])
    expect(at("center")).toEqual(at("left"))
  })
})

describe("the formatting seed", () => {
  const seed = buildFormatDoc()

  it("is valid for the schema", () => {
    expect(() => seed.check()).not.toThrow()
  })

  it("holds every formatting feature, in lists and tables too", () => {
    const seen = new Set<string>()
    seed.descendants((node, _pos, parent) => {
      if (node.attrs.lineHeight != null) seen.add(`lineHeight in ${parent!.type.name}`)
      if (node.attrs.spaceBefore != null || node.attrs.spaceAfter != null) seen.add("spacing")
      if (node.type === citation || node.type === templateVariable) seen.add(`${node.type.name} in ${parent!.type.name}`)
      if (node.type === table) seen.add(`table ${node.attrs.align}`)
      for (const mark of node.marks) seen.add(mark.type.name)
    })
    for (const want of ["lineHeight in doc", "lineHeight in listItem", "lineHeight in tableCell", "spacing", "citation in paragraph", "templateVariable in paragraph", "table left", "table center", "table right", "underline", "highlight", "textColor"]) {
      expect(seen, want).toContain(want)
    }
  })
})
