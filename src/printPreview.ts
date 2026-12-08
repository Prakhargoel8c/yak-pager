/**
 * Print preview: the document cut at the layout's breaks (cutter.ts) into one
 * <section> per page, with margins and page numbers drawn by us, so the print
 * engine never decides where a page ends and preview and printout are the
 * same rendering. A split paragraph becomes two real <p>s: the print document
 * is a throwaway rendering of the doc model, never editor state.
 */
import { DOMSerializer } from "prosemirror-model"
import type { Node as PMNode } from "prosemirror-model"
import type { EditorView } from "prosemirror-view"
import { cutPages } from "./cutter"
import { FONTS, docFont } from "./fonts"
import { DESK_GAP, PAGE_NUMBER_LOOK, PRINT_SHEET_H, SHEET_W, SHEET_H, pageLabel, pageNumberJustify } from "./layout"
import type { PageGeometry } from "./layout"
import { paginationKey } from "./paginationPlugin"
import { blockStyle, pageTopCSS, typographyCSS } from "./typography"
import { isList } from "./units"

/** The editor's @font-face rules, so Kruti Dev and Gayathri print as such. */
function fontFaceCSS(): string {
  const out: string[] = []
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      continue
    }
    for (const rule of Array.from(rules)) if (rule instanceof CSSFontFaceRule) out.push(rule.cssText)
  }
  return out.join("\n")
}

/** The editor's typography; the explicit-break marker keeps its box but prints nothing. */
function typography(scope: string, family: string): string {
  return `${typographyCSS(scope, family)}
${scope} [data-page-break] { visibility: hidden; }
/* The line before a cut is an interior line on screen: a full-width filler after it makes it wrap, so it justifies and its trailing space hangs as there. */
${scope} .cut-here { line-height: 0 !important; }
${scope} .cut-here::after { content: ""; display: inline-block; width: 100%; vertical-align: top; }
`
}

function printCSS(g: PageGeometry, family: string): string {
  return `
${fontFaceCSS()}
@page { size: 210mm 297mm; margin: 0; }
html, body { margin: 0; padding: 0; }
html { --content-w: ${g.contentW}px; }
.sheet {
  width: ${SHEET_W}px;
  height: ${SHEET_H}px;
  box-sizing: border-box;
  padding: ${g.top + g.header}px ${g.right}px ${g.bottom + g.footer}px ${g.left}px;
  position: relative;
  /* As the editor: with no top margin, page 1's first block keeps its space before inside the sheet. */
  display: flow-root;
  page-break-after: always;
}
.sheet:last-child { page-break-after: auto; }
/* A page the editor overfills (a block taller than a page) grows instead of running over the next sheet, and prints on as many sheets of paper as it needs, each with the margins. */
.sheet-over { height: auto; min-height: ${SHEET_H}px; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
${typography(".sheet", family)}
${pageTopCSS(".sheet + .sheet > :first-child")}
.page-num {
  ${PAGE_NUMBER_LOOK}
  display: flex;
  justify-content: ${pageNumberJustify(g.pageNumber)};
  left: ${g.left}px;
  width: ${g.contentW}px;
  top: ${g.header ? g.top : SHEET_H - g.bottom - g.footer}px;
}
/* A sheet that grows carries its footer at its end. */
.sheet-over .page-num { ${g.footer ? `top: auto; bottom: ${g.bottom}px;` : ""} }
/* Drawn from data-num, as in the editor: a number is never text in the document. */
.page-num::after { content: attr(data-num); }
/* One sheet, one sheet of paper: a box that clips is never broken across pages, and it is no taller than the paper. */
@media print {
  .sheet:not(.sheet-over) { height: ${PRINT_SHEET_H}px; overflow: hidden; }
}
@media screen {
  body { background: #d8dde5; padding: ${DESK_GAP}px 0; }
  .sheet { margin: 0 auto ${DESK_GAP}px; background: #fff; box-shadow: 0 2px 8px rgba(31, 35, 40, 0.25); }
}
`
}

/** The node `levels` deep along the first (or last) children of `node`, with its DOM, calling `each` on the way down. */
function descend(node: PMNode, dom: HTMLElement, levels: number, last: boolean, each: (node: PMNode, dom: HTMLElement) => void): void {
  for (let d = 1; d <= levels; d++) {
    each(node, dom)
    if (d === levels || !(isList(node) || node.type.name === "listItem")) return
    ;[node, dom] = last ? [node.lastChild!, dom.lastElementChild as HTMLElement] : [node.firstChild!, dom.firstElementChild as HTMLElement]
  }
}

function renderPages(view: EditorView): HTMLElement[][] {
  const { layout } = paginationKey.getState(view.state)!
  const serializer = DOMSerializer.fromSchema(view.state.schema)
  return cutPages(view.state.doc, layout.breaks).map((page) =>
    page.map((piece) => {
      const el = serializer.serializeNode(piece.node) as HTMLElement
      let cut: HTMLElement | null = null
      descend(piece.node, el, piece.openEnd, true, (node, dom) => {
        if (node.type.name === "table") dom.classList.add("table-continues")
        if (!node.isTextblock) return
        cut = dom
        // The lines move into a span that carries the line height, so the filler line (.cut-here) has none.
        const lines = document.createElement("span")
        lines.style.lineHeight = String(blockStyle(node)!.lineHeight)
        lines.append(...dom.childNodes)
        dom.append(lines)
        dom.classList.add("cut-here")
      })
      // An item cut in two keeps its marker on the page where it starts.
      descend(piece.node, el, piece.continuation, false, (node, dom) => {
        if (node.type.name === "listItem") dom.classList.add("li-continued")
        if (node.type.name === "table") dom.classList.add("table-continued")
      })
      // An empty line holds its height in the editor through a trailing <br>, as does one ending in a hard break.
      for (const block of [el, ...el.querySelectorAll<HTMLElement>("p, h1, h2, h3")]) {
        if (block !== cut && block.matches("p, h1, h2, h3") && (!block.lastChild || block.lastChild.nodeName === "BR")) block.append(document.createElement("br"))
      }
      return el
    })
  )
}

/** Blocks are joined with no whitespace: the column is pre-wrap, so a newline would render as a line. */
function buildPrintHTML(view: EditorView): string {
  const { layout } = paginationKey.getState(view.state)!
  const body = renderPages(view)
    .map((group, i) => {
      const sec = document.createElement("section")
      sec.className = layout.pages[i].fill > layout.geometry.contentH ? "sheet sheet-over" : "sheet"
      sec.append(...group)
      const label = pageLabel(layout.geometry.pageNumber, i + 1, layout.pages.length)
      if (label != null) {
        const num = document.createElement("div")
        num.className = "page-num"
        num.dataset.num = label
        sec.append(num)
      }
      return sec.outerHTML
    })
    .join("")
  const family = FONTS[docFont(view.state)].family
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>yak-pager print preview</title>
<style>${printCSS(layout.geometry, family)}</style>
</head>
<body>${body}</body>
</html>
`
}

let modal: HTMLDivElement | null = null
let refit: (() => void) | null = null

function closeModal(): void {
  modal?.remove()
  modal = null
  refit = null
}

function openPreview(view: EditorView): void {
  closeModal()

  const m = document.createElement("div")
  m.id = "print-modal"
  m.classList.add("pm-loading") // visibility: hidden keeps layout, so the iframe measures

  const head = document.createElement("div")
  head.className = "pm-head"
  const title = document.createElement("span")
  title.textContent = "Print preview"
  const actions = document.createElement("div")
  actions.className = "pm-actions"
  const printBtn = document.createElement("button")
  printBtn.className = "pm-print"
  printBtn.textContent = "Print…"
  const closeBtn = document.createElement("button")
  closeBtn.textContent = "Close"
  actions.append(printBtn, closeBtn)
  head.append(title, actions)

  const body = document.createElement("div")
  body.className = "pm-body"
  const zoom = document.createElement("div")
  zoom.className = "pm-zoom"
  const frame = document.createElement("iframe")
  frame.className = "pm-frame"
  frame.style.width = `${SHEET_W}px`
  frame.srcdoc = buildPrintHTML(view)
  zoom.append(frame)
  body.append(zoom)
  m.append(head, body)

  const fit = () => {
    const avail = body.clientWidth - 48
    const scale = Math.min(1, avail / SHEET_W)
    zoom.style.transform = `scale(${scale})`
    zoom.style.width = `${SHEET_W * scale}px`
    zoom.style.height = `${frame.offsetHeight * scale}px`
  }
  refit = fit

  frame.addEventListener("load", () => {
    frame.style.height = `${frame.contentDocument?.documentElement.scrollHeight ?? 0}px`
    fit()
    m.classList.remove("pm-loading")
  })

  printBtn.onclick = () => {
    const w = frame.contentWindow
    if (!w) return
    // The print run may account for parent transforms; afterprint restores the preview.
    zoom.style.transform = "none"
    w.addEventListener("afterprint", fit, { once: true })
    w.focus()
    w.print()
  }
  closeBtn.onclick = closeModal

  document.body.append(m)
  modal = m
}

export function buildPrintPreviewButton(view: EditorView, mount: HTMLElement): void {
  const b = document.createElement("button")
  b.textContent = "Print preview"
  b.className = "print-preview"
  b.title = "The document cut into one page container per page at the editor's breaks; margins and page numbers are DOM. The preview's own document prints."
  b.onclick = () => openPreview(view)
  mount.append(b)

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modal != null) closeModal()
  })
  window.addEventListener("resize", () => {
    if (modal != null) refit?.()
  })
}
