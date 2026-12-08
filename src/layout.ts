/**
 * Page geometry and the rendering of "a page". The editor is one continuous
 * flow; a page is a region of it. Sheets are painted by CSS on .paper-stack,
 * and each break inserts a gap widget whose box is the whole inter-page
 * space (band + the ragged bottom, --push), so the block after it lands on
 * the next page's content start with no margin of its own. Reflow never
 * touches block DOM: PM rebuilds a block whose attributes are written, but
 * ignores everything inside widgets.
 *
 * Flow coordinates (y=0 is the first content pixel of page 1):
 *   page k content:   [start_k, start_k + contentH)
 *   sheet k:          [start_k - top - header, start_k - top - header + SHEET_H)
 * header and footer are the band reserved for the page number, on its side only.
 *
 * applyGeometry is the only writer of the geometry CSS variables.
 */
import type { PageBreak } from "./solver"

export const PX_PER_IN = 96
/** A4 (210 × 297mm is 793.7 × 1122.5px) in whole px, so every column width is whole. */
export const SHEET_W = 794
export const SHEET_H = 1123
/**
 * A sheet's height on paper. Chrome's A4 page is 1122.56px, so a 1123px
 * sheet would run a fraction of a pixel onto the next page and add one; in
 * print media a sheet is this tall and clips (print CSS in printPreview.ts).
 */
export const PRINT_SHEET_H = 1122
export const DESK_GAP = 24
const BLEED = 8 // shadow room inside the SVG tile, each side
const TILE_W = SHEET_W + 2 * BLEED
const TILE_H = SHEET_H + 2 * BLEED

/** In inches: the document's `margins` attr. */
export interface Margins {
  top: number
  right: number
  bottom: number
  left: number
}

export const DEFAULT_MARGINS: Margins = { top: 1, right: 1, bottom: 1, left: 1 }

/** Smallest writable area a margin choice may leave, in inches. */
export const MIN_CONTENT_IN = 1

/** The margins a document's attr asks for, or the defaults for a malformed value. */
export function marginsOf(attr: unknown): Margins {
  const m = attr as Partial<Margins> | null
  const ok = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0
  if (!m || ![m.top, m.right, m.bottom, m.left].every(ok)) return DEFAULT_MARGINS
  const g = m as Margins
  if (SHEET_H / PX_PER_IN - g.top - g.bottom < MIN_CONTENT_IN) return DEFAULT_MARGINS
  if (SHEET_W / PX_PER_IN - g.left - g.right < MIN_CONTENT_IN) return DEFAULT_MARGINS
  return g
}

/** The document's `pageNumber` attr: the product's PageNumberLayout. */
export interface PageNumber {
  show: boolean
  /** "3 of 12" instead of "3". */
  showCount: boolean
  showOnFirstPage: boolean
  position: "TOP" | "BOTTOM" | null
  alignment: "LEFT" | "CENTER" | "RIGHT" | null
}

export const DEFAULT_PAGE_NUMBER: PageNumber = { show: false, showCount: false, showOnFirstPage: false, position: null, alignment: null }

/** Height reserved out of the text area for the page number, on its side of every page. */
export const PAGE_NUMBER_BAND = 30

/** The setting a document's attr asks for, or the default for a malformed value. */
export function pageNumberOf(attr: unknown): PageNumber {
  const n = attr as Partial<PageNumber> | null
  if (!n || ![n.show, n.showCount, n.showOnFirstPage].every((v) => typeof v === "boolean")) return DEFAULT_PAGE_NUMBER
  if (![null, "TOP", "BOTTOM"].includes(n.position as string | null) || ![null, "LEFT", "CENTER", "RIGHT"].includes(n.alignment as string | null)) return DEFAULT_PAGE_NUMBER
  return n as PageNumber
}

/** The number page `page` (from 1) of `count` shows, or null for none. The editor's CSS generates the same from data-num; print writes this on the sheet. */
export function pageLabel(n: PageNumber, page: number, count: number): string | null {
  if (!n.show || n.position == null || (page === 1 && !n.showOnFirstPage)) return null
  return n.showCount ? `${page} of ${count}` : String(page)
}

/** How a page number looks, in the editor's slots and on the print sheets alike. */
export const PAGE_NUMBER_LOOK = `position: absolute; box-sizing: border-box; height: ${PAGE_NUMBER_BAND}px; align-items: flex-start; font: 16px/28px Arial, sans-serif; letter-spacing: normal; white-space: nowrap; color: #1f2328; pointer-events: none; user-select: none; -webkit-user-select: none;`

export const pageNumberJustify = (n: PageNumber) => (n.alignment === "CENTER" ? "center" : n.alignment === "RIGHT" ? "flex-end" : "flex-start")

/** In px. */
export interface PageGeometry {
  top: number
  right: number
  bottom: number
  left: number
  /** The page number's band, below the top margin or above the bottom one: 0 on the side without it. */
  header: number
  footer: number
  contentW: number
  contentH: number
  /** Inter-page space at a break: footer + bottom margin + desk gap + top margin + header. */
  band: number
  pageNumber: PageNumber
}

export function pageGeometry(m: Margins, pageNumber: PageNumber = DEFAULT_PAGE_NUMBER): PageGeometry {
  const [top, right, bottom, left] = [m.top, m.right, m.bottom, m.left].map((v) => v * PX_PER_IN)
  const header = pageNumber.show && pageNumber.position === "TOP" ? PAGE_NUMBER_BAND : 0
  const footer = pageNumber.show && pageNumber.position === "BOTTOM" ? PAGE_NUMBER_BAND : 0
  return {
    top,
    right,
    bottom,
    left,
    header,
    footer,
    contentW: SHEET_W - left - right,
    contentH: SHEET_H - top - bottom - header - footer,
    band: footer + bottom + DESK_GAP + top + header,
    pageNumber,
  }
}

export const geometryOf = (docAttrs: Record<string, unknown>) => pageGeometry(marginsOf(docAttrs.margins), pageNumberOf(docAttrs.pageNumber))

export interface Page {
  /** Flow y of the page's first content pixel. */
  start: number
  fill: number
  /** At a block boundary, inside a split block, or not at all (page 1). */
  opening: "between" | "inside" | null
}

export interface Layout {
  geometry: PageGeometry
  breaks: PageBreak[]
  pages: Page[]
}

export const emptyLayout = (geometry: PageGeometry): Layout => ({
  geometry,
  breaks: [],
  pages: [{ start: 0, fill: 0, opening: null }],
})

/** Change-checked: an unchanged geometry writes nothing. The page-number options are data attributes, which the CSS draws from. */
export function applyGeometry(stack: HTMLElement, g: PageGeometry) {
  const n = g.pageNumber
  const data: Array<[string, string | null]> = [
    ["pn", g.header ? "top" : g.footer ? "bottom" : null],
    ["pnAlign", n.alignment === "CENTER" ? "center" : n.alignment === "RIGHT" ? "right" : null],
    ["pnCount", n.showCount ? "" : null],
    ["pnFirst", n.showOnFirstPage ? null : "hide"],
  ]
  for (const [name, v] of data) {
    if (v == null) delete stack.dataset[name]
    else if (stack.dataset[name] !== v) stack.dataset[name] = v
  }
  const vars: Array<[string, number]> = [
    ["--sheet-w", SHEET_W],
    ["--bleed", BLEED],
    ["--tile-w", TILE_W],
    ["--tile-h", TILE_H],
    ["--margin-top", g.top],
    ["--margin-right", g.right],
    ["--margin-bottom", g.bottom],
    ["--margin-left", g.left],
    ["--header-h", g.header],
    ["--footer-h", g.footer],
    ["--content-h", g.contentH],
    ["--content-w", g.contentW],
    ["--band", g.band],
  ]
  for (const [name, px] of vars) {
    const v = `${px}px`
    if (stack.style.getPropertyValue(name) !== v) stack.style.setProperty(name, v)
  }
}

const SHEET_URI = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns='http://www.w3.org/2000/svg' width='${TILE_W}' height='${TILE_H}'>` +
    `<defs><filter id='s' x='-4%' y='-4%' width='108%' height='108%'>` +
    `<feDropShadow dx='0' dy='1.5' stdDeviation='2.5' flood-color='#1f2937' flood-opacity='0.25'/>` +
    `</filter></defs>` +
    `<rect x='${BLEED}' y='${BLEED}' width='${SHEET_W}' height='${SHEET_H}' fill='#ffffff' filter='url(%23s)'/>` +
    `</svg>`
)}`

function setStyleIfChanged(el: HTMLElement, prop: "backgroundImage" | "backgroundPosition" | "paddingBottom", value: string) {
  if (el.style[prop] !== value) el.style[prop] = value
}

/**
 * One background layer per page at its start, plus stack padding to complete
 * the last sheet. The page count is one attribute (the last page's own
 * number) and, when numbers read "k of N", one variable every gap's label
 * reads; --last-footer is the flow y of the last page's footer band, which
 * no gap draws. Change-checked.
 */
export function paintSheets(stack: HTMLElement, layout: Layout) {
  const { pages, geometry: g } = layout
  const image = Array(pages.length).fill(`url("${SHEET_URI}")`).join(", ")
  const position = pages.map((p) => `0px ${p.start}px`).join(", ")
  const fillLast = pages[pages.length - 1]?.fill ?? 0
  const paddingBottom = Math.max(g.footer ? g.footer + g.bottom + BLEED : 0, g.footer + g.bottom + g.contentH + BLEED - fillLast)
  setStyleIfChanged(stack, "backgroundImage", image)
  setStyleIfChanged(stack, "backgroundPosition", position)
  setStyleIfChanged(stack, "paddingBottom", `${paddingBottom}px`)
  const count = String(pages.length)
  if (stack.dataset.pages !== count) stack.dataset.pages = count
  const of = g.pageNumber.showCount && (g.header || g.footer) ? `"${count}"` : ""
  if (stack.style.getPropertyValue("--page-count") !== of) stack.style.setProperty("--page-count", of)
  const last = pages[pages.length - 1]
  const lastFooter = g.footer ? `${last.start + Math.max(last.fill, g.contentH)}px` : ""
  if (stack.style.getPropertyValue("--last-footer") !== lastFooter) stack.style.setProperty("--last-footer", lastFooter)
}

/**
 * The gap widget. Its children sit at fixed offsets below the ragged bottom,
 * so a pooled element's internals never change when its break moves; between
 * two table rows it is a <tr> with one cell spanning the table. It holds
 * the footer slot of the page above and the header slot of the page below;
 * each number is drawn by CSS from data-num, so a selection across a page
 * boundary never picks it up, and a pooled element's numbers never change.
 */
export function makeGapDOM(pageIdx: number, row: boolean): HTMLElement {
  const el = document.createElement(row ? "tr" : "div")
  el.className = "page-gap"
  el.dataset.page = String(pageIdx)
  el.setAttribute("contenteditable", "false")
  const rule = document.createElement("div")
  rule.className = "gap-rule"
  const slot = (side: "foot" | "head", page: number) => {
    const num = document.createElement("div")
    num.className = `gap-num gap-${side}`
    num.dataset.num = String(page)
    return num
  }
  ;(row ? el.appendChild(document.createElement("td")) : el).append(rule, slot("foot", pageIdx + 1), slot("head", pageIdx + 2))
  return el
}

export function setGapColspan(row: HTMLElement, span: number) {
  const cell = row.firstChild as HTMLTableCellElement
  if (cell.colSpan !== span) cell.colSpan = span
}

/** --push: the ragged space above the gap. Change-checked. */
export function setGapPush(widgetEl: HTMLElement, px: number) {
  const v = `${px}px`
  if (widgetEl.style.getPropertyValue("--push") !== v) widgetEl.style.setProperty("--push", v)
}
