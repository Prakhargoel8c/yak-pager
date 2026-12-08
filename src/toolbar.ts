/**
 * Toolbar — marks, block type, alignment, margins, tables, lists and the
 * explicit page break (the one kind of break that is a document node).
 * Everything here is an ordinary transaction with steps, undoable and
 * serialized; computed pagination never is.
 */
import type { EditorView } from "prosemirror-view"
import { toggleMark, setBlockType } from "prosemirror-commands"
import { mergeCells, splitCell } from "prosemirror-tables"
import type { Command } from "prosemirror-state"
import type { Mark, MarkType, Node } from "prosemirror-model"
import type { EditorState } from "prosemirror-state"
import { schema } from "./schema"
import { FONTS, docFont, fontKeyOf, isFontKey } from "./fonts"
import type { FontKey } from "./fonts"
import { buildPageSetup } from "./pageSetup"
import { insertTable, setTableAlign } from "./tables"
import { toggleList } from "./lists"

const { strong, em, underline, highlight, textColor, fontSize, fontFamily } = schema.marks

/**
 * The font at the cursor: the text's fontFamily mark, else the document's
 * base font. Over a selection, the one font all its text shares, or
 * "mixed". "other" is a family not in FONTS (pasted).
 */
function fontAt(state: EditorState): FontKey | "mixed" | "other" {
  const base = docFont(state)
  const of = (marks: readonly Mark[]) => {
    const m = fontFamily.isInSet(marks)
    return m ? (fontKeyOf(m.attrs.family as string) ?? "other") : base
  }
  const { selection, storedMarks } = state
  if (selection.empty) return of(storedMarks ?? selection.$from.marks())
  const seen = new Set<string>()
  state.doc.nodesBetween(selection.from, selection.to, (node) => {
    if (node.isText) seen.add(of(node.marks))
  })
  if (seen.size === 0) return base
  return seen.size === 1 ? ([...seen][0] as FontKey | "other") : "mixed"
}

/** Replaces `type` on the selection with `mark` (null removes it), or on what is typed next. */
function setMark(type: MarkType, mark: Mark | null): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection
    const tr = state.tr
    if (empty) {
      tr.removeStoredMark(type)
      if (mark) tr.addStoredMark(mark)
    } else {
      tr.removeMark(from, to, type)
      if (mark) tr.addMark(from, to, mark)
    }
    dispatch?.(tr)
    return true
  }
}

/** The document's base font is no mark at all, so choosing it removes the fontFamily mark. */
const setFont = (font: FontKey, state: EditorState): Command =>
  setMark(fontFamily, font === docFont(state) ? null : fontFamily.create({ family: FONTS[font].family }))

/**
 * Set one attr on every block in the selection that carries it. Not one
 * blanket `setBlockType`: over a selection it would convert a heading into
 * a paragraph.
 */
export function setBlockAttr(name: string, value: unknown): Command {
  return (state, dispatch) => {
    const { from, to } = state.selection
    const tr = state.tr
    let touched = false
    state.doc.nodesBetween(from, to, (node: Node, pos: number) => {
      if (!(name in node.attrs) || node.type.name === "table" || node.attrs[name] === value) return
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, [name]: value })
      touched = true
    })
    if (!touched) return false
    dispatch?.(tr)
    return true
  }
}

export const setAlign = (align: string): Command => setBlockAttr("align", align)

/** An inline atom at the cursor, carrying the marks typing there would. */
export function insertAtom(type: "citation" | "templateVariable", attrs: Record<string, string>): Command {
  return (state, dispatch) => {
    const { $from } = state.selection
    if (!$from.parent.inlineContent) return false
    dispatch?.(state.tr.replaceSelectionWith(schema.nodes[type].create(attrs, null, state.storedMarks ?? $from.marks()), false).scrollIntoView())
    return true
  }
}

export const insertPageBreak: Command = (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(schema.nodes.pageBreak.create()).scrollIntoView())
  return true
}

/** Shift-Enter: a line end inside a block. Refused where inline content can't go (a selected block node). */
export const insertHardBreak: Command = (state, dispatch) => {
  if (!state.selection.$from.parent.inlineContent) return false
  dispatch?.(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView())
  return true
}

const FONT_SIZES = [12, 14, 16, 18, 20, 24, 32]

const icon = (d: string) =>
  `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`

const ICONS = {
  bold: icon("M6 4h8a4 4 0 0 1 0 8H6zM6 12h9a4 4 0 0 1 0 8H6z"),
  italic: icon("M19 4h-9M14 20H5M15 4 9 20"),
  underline: icon("M6 4v6a6 6 0 0 0 12 0V4M4 20h16"),
  bullets: icon("M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"),
  numbers: icon("M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"),
  highlight: icon("m9 11-6 6v3h9l3-3M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"),
  table: icon("M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 9h18M3 15h18M12 3v18"),
}

const ALIGNMENTS: Array<[value: string, label: string, icon: string]> = [
  ["left", "Left align", icon("M21 6H3M15 12H3M17 18H3")],
  ["center", "Centre align", icon("M21 6H3M17 12H7M19 18H5")],
  ["right", "Right align", icon("M21 6H3M21 12H9M21 18H7")],
  ["justify", "Justify", icon("M3 6h18M3 12h18M3 18h18")],
]

const LINE_HEIGHTS = [1, 1.15, 1.5, 2]
const SPACINGS = [0, 6, 12, 24]
const COLORS: Array<[string, string]> = [
  ["", "Colour"],
  ["#c5221f", "Red"],
  ["#1a56db", "Blue"],
  ["#067a57", "Green"],
]
const numberOrNull = (v: string) => (v === "" ? null : Number(v))

const BLOCKS: Array<[string, Command]> = [
  ["Paragraph", setBlockType(schema.nodes.paragraph)],
  ["Heading 1", setBlockType(schema.nodes.heading, { level: 1 })],
  ["Heading 2", setBlockType(schema.nodes.heading, { level: 2 })],
  ["Heading 3", setBlockType(schema.nodes.heading, { level: 3 })],
]

function button(html: string, title: string, onclick: () => void, className = ""): HTMLButtonElement {
  const b = document.createElement("button")
  b.innerHTML = html
  b.title = title
  b.className = className
  b.onclick = onclick
  return b
}

function select(title: string, options: Array<[value: string, label: string]>, onchange: (value: string) => void): HTMLSelectElement {
  const sel = document.createElement("select")
  sel.title = title
  for (const [value, label] of options) sel.append(new Option(label, value))
  sel.onchange = () => onchange(sel.value)
  return sel
}

export function buildToolbar(view: EditorView, mount: HTMLElement): { sync: () => void } {
  const run = (cmd: Command) => () => {
    cmd(view.state, view.dispatch, view)
    view.focus()
  }

  const strongBtn = button(ICONS.bold, "Bold (Mod-B)", run(toggleMark(strong)))
  const emBtn = button(ICONS.italic, "Italic (Mod-I)", run(toggleMark(em)))
  const sizeSel = select(
    "Font size",
    [["", "Size"], ...FONT_SIZES.map((s): [string, string] => [String(s), `${s}px`])],
    (v) => run(setMark(fontSize, v === "" ? null : fontSize.create({ size: Number(v) })))()
  )
  const fontSel = select(
    "Font",
    Object.entries(FONTS).map(([key, font]): [string, string] => [key, font.label]),
    (v) => isFontKey(v) && run(setFont(v, view.state))()
  )
  fontSel.className = "font-select"
  // Shown, not chosen: the selection holds several fonts, or one not listed.
  for (const [value, label] of [["mixed", "Mixed fonts"], ["other", "Other font"]]) {
    const o = new Option(label, value)
    o.disabled = true
    o.hidden = true
    fontSel.append(o)
  }
  const blockSel = select(
    "Block type",
    BLOCKS.map(([label]): [string, string] => [label, label]),
    (v) => run(BLOCKS.find(([label]) => label === v)![1])()
  )
  const underlineBtn = button(ICONS.underline, "Underline", run(toggleMark(underline)))
  const highlightBtn = button(ICONS.highlight, "Highlight", run(toggleMark(highlight)))
  const colorSel = select("Text colour", COLORS, (v) => run(setMark(textColor, v === "" ? null : textColor.create({ color: v })))())
  const alignBtns = ALIGNMENTS.map(([value, label, svg]) => {
    const b = button(svg, label, run(setAlign(value)))
    b.dataset.align = value
    return b
  })
  const lineSel = select(
    "Line height",
    [["", "Line height"], ...LINE_HEIGHTS.map((h): [string, string] => [String(h), `Line ${h}`])],
    (v) => run(setBlockAttr("lineHeight", numberOrNull(v)))()
  )
  const spacing = (title: string, label: string, attr: string) =>
    select(title, [["", `Space ${label}`], ...SPACINGS.map((n): [string, string] => [String(n), `${n}px ${label}`])], (v) =>
      run(setBlockAttr(attr, numberOrNull(v)))()
    )
  const beforeSel = spacing("Space before the block", "before", "spaceBefore")
  const afterSel = spacing("Space after the block", "after", "spaceAfter")
  const tableAlignSel = select("Table alignment", [["", "Table align"], ["left", "Table left"], ["center", "Table centre"], ["right", "Table right"]], (v) =>
    run(setTableAlign(v))()
  )
  tableAlignSel.options[0].hidden = true
  const mergeBtn = button("Merge cells", "Merge the selected cells", run(mergeCells), "merge-cells")
  const splitBtn = button("Split cell", "Split a merged cell", run(splitCell), "split-cell")
  const citationBtn = button("Cite", "Insert a citation", run(insertAtom("citation", { text: "State v. Example, (2020) 4 SCC 123" })), "insert-citation")
  const variableBtn = button("{var}", "Insert a template variable", run(insertAtom("templateVariable", { name: "case_number" })), "insert-variable")
  const pageSetup = buildPageSetup(view, run)
  const pbBtn = button("Page break", "Insert explicit page break (Mod-Enter)", run(insertPageBreak))
  const tableBtn = button(`${ICONS.table} Table`, "Insert a 3 × 3 table with a header row", run(insertTable()), "insert-table")
  const bulletBtn = button(ICONS.bullets, 'Bullet list (type "- ")', run(toggleList(schema.nodes.bulletList)), "bullet-list")
  const orderedBtn = button(ICONS.numbers, 'Numbered list (type "1. ")', run(toggleList(schema.nodes.orderedList)), "ordered-list")

  const seg = (...els: HTMLElement[]) => {
    const g = document.createElement("span")
    g.className = "tb-seg"
    g.append(...els)
    return g
  }
  mount.append(fontSel, sizeSel, blockSel, seg(strongBtn, emBtn, underlineBtn, bulletBtn, orderedBtn), seg(highlightBtn), colorSel, seg(...alignBtns), tableBtn)
  const formatBar = document.createElement("div")
  formatBar.id = "formatbar"
  formatBar.append(pbBtn, citationBtn, variableBtn, mergeBtn, splitBtn, tableAlignSel, lineSel, beforeSel, afterSel, pageSetup.el)
  mount.after(formatBar)

  const sync = () => {
    const { state } = view
    const { selection, storedMarks } = state
    const marksAt = storedMarks ?? selection.$from.marks()
    const range = !selection.empty
    strongBtn.classList.toggle("active", range ? state.doc.rangeHasMark(selection.from, selection.to, strong) : strong.isInSet(marksAt) != null)
    emBtn.classList.toggle("active", range ? state.doc.rangeHasMark(selection.from, selection.to, em) : em.isInSet(marksAt) != null)
    underlineBtn.classList.toggle("active", range ? state.doc.rangeHasMark(selection.from, selection.to, underline) : underline.isInSet(marksAt) != null)
    highlightBtn.classList.toggle("active", range ? state.doc.rangeHasMark(selection.from, selection.to, highlight) : highlight.isInSet(marksAt) != null)
    colorSel.value = (textColor.isInSet(marksAt)?.attrs.color as string | undefined) ?? ""
    const fs = fontSize.isInSet(marksAt)
    sizeSel.value = fs ? String(fs.attrs.size) : ""
    fontSel.value = fontAt(state)
    const parent = selection.$from.parent
    blockSel.value = parent.type.name === "heading" ? `Heading ${parent.attrs.level}` : "Paragraph"
    for (const b of alignBtns) b.classList.toggle("active", parent.attrs.align === b.dataset.align)
    const shown = (v: unknown) => (v == null ? "" : String(v))
    lineSel.value = shown(parent.attrs.lineHeight)
    beforeSel.value = shown(parent.attrs.spaceBefore)
    afterSel.value = shown(parent.attrs.spaceAfter)
    let tableAlign = ""
    for (let d = selection.$from.depth; d > 0; d--) if (selection.$from.node(d).type.name === "table") tableAlign = selection.$from.node(d).attrs.align
    tableAlignSel.value = tableAlign
    tableAlignSel.disabled = tableAlign === ""
    pageSetup.sync()
  }
  sync()
  return { sync }
}
