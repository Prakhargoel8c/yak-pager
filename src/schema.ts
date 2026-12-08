/**
 * No page nodes: computed breaks live in plugin state only. `pageBreak` is
 * authorial intent, so it is a document node like any other. Alignment is a
 * node attr for the same reason; "left" renders with no style attribute.
 */
import { Schema } from "prosemirror-model"
import type { Node, Mark, DOMOutputSpec } from "prosemirror-model"
import { nodes as basicNodes, marks as basicMarks } from "prosemirror-schema-basic"
import { tableNodes } from "prosemirror-tables"
import { DEFAULT_MARGINS, DEFAULT_PAGE_NUMBER } from "./layout"
import { tableAlignOf, tableToDOM } from "./tables"

const { text, hard_break, horizontal_rule } = basicNodes

/** The base font (a FONTS key), page margins in inches and the page-number setting: all undoable doc attrs. */
const doc = { ...basicNodes.doc, attrs: { font: { default: "georgia" }, margins: { default: DEFAULT_MARGINS }, pageNumber: { default: DEFAULT_PAGE_NUMBER } } }
const { strong, em } = basicMarks

const ALIGN_VALUES = ["left", "center", "right", "justify"]

/** Per-block overrides of the block style: null keeps typography.ts's value. Spacing is margin: between two blocks the larger wins. */
const blockAttr = {
  align: { default: "left" },
  lineHeight: { default: null },
  spaceBefore: { default: null },
  spaceAfter: { default: null },
}

const numberOf = (v: string): number | null => (v !== "" && Number.isFinite(parseFloat(v)) ? parseFloat(v) : null)

function blockFromDOM(dom: string | HTMLElement) {
  const style = (dom as HTMLElement).style
  return {
    align: ALIGN_VALUES.includes(style.textAlign) ? style.textAlign : "left",
    lineHeight: /^[\d.]+$/.test(style.lineHeight) ? parseFloat(style.lineHeight) : null,
    spaceBefore: numberOf(style.marginTop),
    spaceAfter: numberOf(style.marginBottom),
  }
}

function blockAttrs(node: Node): { style?: string } {
  const { align, lineHeight, spaceBefore, spaceAfter } = node.attrs
  const style = [
    align && align !== "left" ? `text-align: ${align}` : "",
    lineHeight != null ? `line-height: ${lineHeight}` : "",
    spaceBefore != null ? `margin-top: ${spaceBefore}px` : "",
    spaceAfter != null ? `margin-bottom: ${spaceAfter}px` : "",
  ].filter(Boolean)
  return style.length ? { style: style.join("; ") } : {}
}

const paragraph = {
  attrs: blockAttr,
  content: "inline*",
  group: "block",
  parseDOM: [{ tag: "p", getAttrs: blockFromDOM }],
  toDOM(node: Node): DOMOutputSpec {
    return ["p", blockAttrs(node), 0]
  },
}

const heading = {
  attrs: { level: { default: 1 }, ...blockAttr },
  content: "inline*",
  group: "block",
  defining: true,
  parseDOM: ([1, 2, 3] as const).map((level) => ({
    tag: "h" + level,
    getAttrs(dom: string | HTMLElement) {
      return { level, ...blockFromDOM(dom) }
    },
  })),
  toDOM(node: Node): DOMOutputSpec {
    return ["h" + node.attrs.level, blockAttrs(node), 0]
  },
}

/** Rendered as a visible marker strip so the author can see and delete it. */
const pageBreak = {
  group: "block",
  atom: true,
  selectable: true,
  parseDOM: [{ tag: "div[data-page-break]" }],
  toDOM(): DOMOutputSpec {
    return ["div", { "data-page-break": "true" }]
  },
}

const fontSize = {
  attrs: { size: { default: 16 } },
  parseDOM: [
    {
      tag: "span[style]",
      consuming: false,
      getAttrs(dom: string | HTMLElement) {
        const el = dom as HTMLElement
        const m = el.style.fontSize.match(/^(\d+(?:\.\d+)?)px$/)
        return m ? { size: Math.round(parseFloat(m[1])) } : false
      },
    },
  ],
  toDOM(mark: Mark): DOMOutputSpec {
    return ["span", { style: `font-size: ${mark.attrs.size}px` }]
  },
}

/** A run in a font other than the document's. Inclusive: typing on from a run keeps its font. */
const fontFamily = {
  attrs: { family: {} },
  parseDOM: [
    {
      tag: "span[style]",
      consuming: false,
      getAttrs(dom: string | HTMLElement) {
        const family = (dom as HTMLElement).style.fontFamily
        return family ? { family } : false
      },
    },
  ],
  toDOM(mark: Mark): DOMOutputSpec {
    const family = mark.attrs.family as string
    const attrs: Record<string, string> = { style: `font-family: ${family}` }
    // Kruti Dev text is ASCII underneath: spellcheck would flag every word.
    if (/^["']?Kruti Dev/i.test(family)) attrs.spellcheck = "false"
    return ["span", attrs]
  },
}

const underline = {
  parseDOM: [{ tag: "u" }, { style: "text-decoration=underline" }],
  toDOM: (): DOMOutputSpec => ["u", 0],
}

const highlight = {
  attrs: { color: { default: "#fff3a3" } },
  parseDOM: [{ tag: "mark", getAttrs: (dom: string | HTMLElement) => ({ color: (dom as HTMLElement).style.backgroundColor || "#fff3a3" }) }],
  toDOM: (mark: Mark): DOMOutputSpec => ["mark", { style: `background-color: ${mark.attrs.color}` }, 0],
}

const textColor = {
  attrs: { color: {} },
  parseDOM: [
    {
      tag: "span[style]",
      consuming: false,
      getAttrs(dom: string | HTMLElement) {
        const color = (dom as HTMLElement).style.color
        return color ? { color } : false
      },
    },
  ],
  toDOM: (mark: Mark): DOMOutputSpec => ["span", { style: `color: ${mark.attrs.color}` }, 0],
}

/** Inline atoms: one document position each, whatever the length of the text they show. */
const citation = {
  group: "inline",
  inline: true,
  atom: true,
  // Its own font, kept on the node: a Yjs round trip drops an atom's marks, so after a reload this is all it has.
  attrs: {
    text: { default: "" },
    selectedCitation: { default: null },
    fontSize: { default: null },
    fontFamily: { default: null },
    bold: { default: false },
    italic: { default: false },
  },
  parseDOM: [
    {
      tag: "span.citation",
      getAttrs: (dom: string | HTMLElement) => {
        const el = dom as HTMLElement
        const { fontSize, fontFamily, fontWeight, fontStyle } = el.style
        return {
          text: el.textContent ?? "",
          fontSize: /^[\d.]+px$/.test(fontSize) ? parseFloat(fontSize) : null,
          fontFamily: fontFamily || null,
          bold: fontWeight === "bold" || fontWeight === "700",
          italic: fontStyle === "italic",
        }
      },
    },
  ],
  toDOM: (node: Node): DOMOutputSpec => {
    const { fontSize, fontFamily, bold, italic } = node.attrs
    const style = [
      fontSize != null ? `font-size: ${fontSize}px` : "",
      fontFamily != null ? `font-family: ${fontFamily}` : "",
      bold ? "font-weight: bold" : "",
      italic ? "font-style: italic" : "",
    ].filter(Boolean)
    const attrs: Record<string, string> = { class: "citation", "data-atom": "" }
    if (style.length > 0) attrs.style = style.join("; ")
    return ["span", attrs, node.attrs.selectedCitation ?? node.attrs.text]
  },
}

const templateVariable = {
  group: "inline",
  inline: true,
  atom: true,
  attrs: { name: { default: "" } },
  parseDOM: [
    {
      tag: 'span[data-type="templateVariable"]',
      getAttrs: (dom: string | HTMLElement) => ({ name: (dom as HTMLElement).getAttribute("data-name") ?? "" }),
    },
  ],
  toDOM: (node: Node): DOMOutputSpec => [
    "span",
    { "data-type": "templateVariable", "data-name": node.attrs.name, "data-atom": "" },
    node.attrs.name,
  ],
}

/** TipTap's table shape: table > tableRow > tableCell | tableHeader, cells hold blocks. */
const pmTables = tableNodes({ tableGroup: "block", cellContent: "block+", cellAttributes: {} })
const table = {
  ...pmTables.table,
  content: "tableRow+",
  attrs: { align: { default: "left" } },
  parseDOM: [
    {
      tag: "table",
      getAttrs: (dom: string | HTMLElement) => ({ align: tableAlignOf((dom as HTMLElement).closest("[data-align]")?.getAttribute("data-align")) }),
    },
  ],
  toDOM: tableToDOM,
}
const tableRow = { ...pmTables.table_row, content: "(tableCell | tableHeader)*" }

/** TipTap's list shape: bulletList | orderedList (start) > listItem > paragraph block*. */
const bulletList = {
  content: "listItem+",
  group: "block list",
  parseDOM: [{ tag: "ul" }],
  toDOM: (): DOMOutputSpec => ["ul", 0],
}
const orderedList = {
  attrs: { start: { default: 1 } },
  content: "listItem+",
  group: "block list",
  parseDOM: [
    {
      tag: "ol",
      getAttrs: (dom: string | HTMLElement) => {
        const start = (dom as HTMLElement).getAttribute("start")
        return { start: start ? parseInt(start, 10) : 1 }
      },
    },
  ],
  toDOM: (node: Node): DOMOutputSpec => ["ol", node.attrs.start === 1 ? {} : { start: node.attrs.start }, 0],
}
/** An item's own font: its paragraphs inherit it, as do the items nested in it. */
const listItem = {
  attrs: { fontSize: { default: null }, fontFamily: { default: null } },
  content: "paragraph block*",
  defining: true,
  parseDOM: [
    {
      tag: "li",
      getAttrs: (dom: string | HTMLElement) => {
        const { fontSize, fontFamily } = (dom as HTMLElement).style
        return { fontSize: /^[\d.]+px$/.test(fontSize) ? parseFloat(fontSize) : null, fontFamily: fontFamily || null }
      },
    },
  ],
  toDOM(node: Node): DOMOutputSpec {
    const { fontSize, fontFamily } = node.attrs
    const style = [fontSize != null ? `font-size: ${fontSize}px` : "", fontFamily != null ? `font-family: ${fontFamily}` : ""].filter(Boolean)
    return ["li", style.length ? { style: style.join("; ") } : {}, 0]
  },
}

export const schema = new Schema({
  nodes: {
    doc,
    paragraph,
    heading,
    text,
    hard_break,
    horizontal_rule,
    pageBreak,
    table,
    tableRow,
    tableCell: pmTables.table_cell,
    tableHeader: pmTables.table_header,
    bulletList,
    orderedList,
    listItem,
    citation,
    templateVariable,
  },
  marks: { strong, em, underline, highlight, textColor, fontSize, fontFamily },
})
