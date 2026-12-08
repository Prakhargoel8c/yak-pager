/** The one table of block styles: the editor's CSS, Pretext's model and the print CSS are all generated from it. */
import type { Node as PMNode } from "prosemirror-model"

export interface BlockStyle {
  size: number
  /** Unitless: a run in another font size gets size × this. */
  lineHeight: number
  weight: number
  /** Margins: between two blocks the larger of one's `after` and the next's `before` shows, not the sum. */
  before: number
  after: number
}

export const PARAGRAPH: BlockStyle = { size: 16, lineHeight: 1.5, weight: 400, before: 0, after: 10 }
export const HEADINGS: Record<number, BlockStyle> = {
  1: { size: 28, lineHeight: 1.25, weight: 700, before: 18, after: 10 },
  2: { size: 22, lineHeight: 1.3, weight: 700, before: 16, after: 8 },
  3: { size: 18, lineHeight: 1.35, weight: 600, before: 12, after: 8 },
}

/** The node's own line height and spacing over the base style; the same object when it sets none. */
function withAttrs(base: BlockStyle, node: PMNode): BlockStyle {
  const { lineHeight, spaceBefore, spaceAfter } = node.attrs
  if (lineHeight == null && spaceBefore == null && spaceAfter == null) return base
  return { ...base, lineHeight: lineHeight ?? base.lineHeight, before: spaceBefore ?? base.before, after: spaceAfter ?? base.after }
}

function baseStyle(node: PMNode): BlockStyle | null {
  if (node.type.name === "paragraph") return PARAGRAPH
  if (node.type.name === "heading") return HEADINGS[node.attrs.level as number] ?? null
  return null
}

export function blockStyle(node: PMNode): BlockStyle | null {
  const base = baseStyle(node)
  return base && withAttrs(base, node)
}

/** Whole px per level, so Pretext breaks lines where the browser does. Lists add no height of their own, and no padding or border, so the margins of the blocks in them collapse through. */
export const LIST = { indent: 24 }

/** How many lists deep the generated CSS reaches. */
const LIST_DEPTH = 5

/**
 * Borders are separate, never collapsed: every cell draws its right and
 * bottom border and the table its top. The left line is a shadow on each row's
 * first cell, so it takes no width and stops at a gap row; where the first
 * column is merged from above, it falls on that cell's right border. A row's height
 * is then independent of its place in the table.
 */
export const TABLE = { padX: 8, padY: 6, border: 1, tail: 10, minCol: 25, line: "#c3c9d2", head: "#f3f5f8" }

export function cellBlockStyle(node: PMNode, header: boolean): BlockStyle | null {
  const s = baseStyle(node)
  if (!s) return null
  return withAttrs({ ...s, before: 0, after: 0, weight: header && node.type.name === "paragraph" ? 700 : s.weight }, node)
}

/** A template variable is one unbreakable inline-block chip in its own font, whatever the text around it. */
export const VARIABLE = { family: '"Courier New", Courier, monospace', weight: 600, padX: 8 }

export const INK = "#1f2328"

/** Shared with the edge-line probe in pretextMeasure.ts. */
export const TEXT_FLOW =
  "word-wrap: break-word; white-space: pre-wrap; -webkit-font-variant-ligatures: none; font-variant-ligatures: none"

const block = (s: BlockStyle) =>
  `font-size: ${s.size}px; line-height: ${s.lineHeight}; margin: ${s.before}px 0 ${s.after}px; font-weight: ${s.weight};`

/** --list-w: the column less one LIST.indent per enclosing list, for the tables inside (the deeper rule is the more specific). */
const listWidths = (scope: string) =>
  Array.from({ length: LIST_DEPTH }, (_, i) => {
    const lists = Array.from({ length: i + 1 }, () => ":is(ul, ol)").join(" ")
    return `${scope} ${lists} { --list-w: calc(var(--content-w) - ${(i + 1) * LIST.indent}px); }`
  }).join("\n")

/** A block that ends a page drops its bottom margin, so the gap starts at its box: the block before the gap, or the last one in the lists and items that end there. Not before a row gap, and never into a table. */
const beforeGap = (scope: string) => {
  const through = ":is(ul, ol, li)"
  const nested = Array.from({ length: 2 * LIST_DEPTH }, (_, i) => `${scope} ${through}:has(+ div.page-gap)${` > ${through}:last-child`.repeat(i)} > :last-child`)
  return [`${scope} :has(+ div.page-gap)`, ...nested].join(",\n")
}

/** A block that starts a page after a break drops its top margin, so its box starts at the page's content top: `opener` (the block after the gap), or the first one in the lists and items that start there. */
export const pageTopCSS = (opener: string) => {
  const through = ":is(ul, ol, li)"
  const nested = Array.from({ length: 2 * LIST_DEPTH }, (_, i) => `${opener}${through}${` > ${through}:first-child`.repeat(i)} > :first-child`)
  return `${[opener, ...nested].join(",\n")} { margin-top: 0 !important; }`
}

/**
 * An item has no line height of its own, and every block sets its own: the
 * marker takes the item's, and one taller than the block's first line pushes
 * the block down.
 */
export function typographyCSS(scope: string, family: string): string {
  return `
${scope} { font-family: ${family}; font-size: ${PARAGRAPH.size}px; line-height: ${PARAGRAPH.lineHeight}; color: ${INK}; ${TEXT_FLOW}; }
${scope} > * { margin: 0; }
${scope} p { margin: ${PARAGRAPH.before}px 0 ${PARAGRAPH.after}px; line-height: ${PARAGRAPH.lineHeight}; }
${scope} h1 { ${block(HEADINGS[1])} }
${scope} h2 { ${block(HEADINGS[2])} }
${scope} h3 { ${block(HEADINGS[3])} }
${scope} hr { border: none; border-top: 2px solid #c3c9d2; margin: 0; padding: 14px 0; }
${scope} [data-page-break] { border-top: 1px dashed #c5221f; padding: 6px 0 10px; position: relative; user-select: none; }
${scope} mark { color: inherit; }
${scope} .citation { color: #067a57; text-decoration: underline; text-decoration-color: #067a57; cursor: pointer; }
${scope} [data-type="templateVariable"] { font-family: ${VARIABLE.family}; font-weight: ${VARIABLE.weight}; padding: 0 ${VARIABLE.padX}px; background: #fde68a; display: inline-block; white-space: nowrap; }
${scope} .tableWrapper { padding-bottom: ${TABLE.tail}px; clear: both; }
${scope} .tableWrapper[data-align="center"] table { margin: 0 auto; }
${scope} .tableWrapper[data-align="right"] table { margin-left: auto; }
${scope} table { border-collapse: separate; border-spacing: 0; table-layout: fixed; border-top: ${TABLE.border}px solid ${TABLE.line}; }
${scope} td, ${scope} th { box-sizing: border-box; padding: ${TABLE.padY}px ${TABLE.padX}px; border: 0 solid ${TABLE.line}; border-width: 0 ${TABLE.border}px ${TABLE.border}px 0; vertical-align: top; text-align: start; font-weight: 400; position: relative; }
${scope} th { font-weight: 700; background: ${TABLE.head}; }
${scope} tr > :first-child { box-shadow: -${TABLE.border}px 0 0 ${TABLE.line}; }
${scope} ul, ${scope} ol { margin: 0; padding: 0 0 0 ${LIST.indent}px; }
${listWidths(scope)}
${scope} li { margin: 0; padding: 0; line-height: 0; }
${scope} .li-continued { list-style-type: none; }
${scope} td > *, ${scope} th > * { margin: 0; }
${beforeGap(scope)} { margin-bottom: 0 !important; }
${pageTopCSS(`${scope} div.page-gap + *`)}
${scope} .page-gap + tr > *, ${scope} .table-continued tr:first-child > * { box-shadow: inset 0 ${TABLE.border}px 0 ${TABLE.line}; }
${scope} .page-gap + tr > :first-child, ${scope} .table-continued tr:first-child > :first-child { box-shadow: inset 0 ${TABLE.border}px 0 ${TABLE.line}, -${TABLE.border}px 0 0 ${TABLE.line}; }
${scope} .table-continued table { border-top-width: 0; }
${scope} .table-continues { padding-bottom: 0; }
`
}
