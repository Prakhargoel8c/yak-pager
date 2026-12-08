/**
 * The print check shared by the browser suites: opens the print preview on
 * whatever the editor holds, compares it with the live layout page by page
 * (text, word positions, block boxes, list markers, table continuations,
 * page numbers and their bands), then prints the preview's document to PDF
 * and counts pages.
 * The editor side is read from the live DOM's geometry, never from the
 * cutter, so the two are independent.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const TOL = 0.5
/** A4 in whole px, the sheet on paper (src/layout.ts), the band a page number reserves, and A4 in PDF points. */
const SHEET_W = 794
const SHEET_H = 1123
const PRINT_SHEET_H = 1122
const NUMBER_BAND = 30
const A4_PT = [595.28, 841.89]
/** PRINT_PDF_DIR=some/dir keeps every PDF the check prints, named after the state. */
const PDF_DIR = process.env.PRINT_PDF_DIR

/** Runs in the page: the editor's pages and the preview's sheets, measured the same way. */
function measure() {
  const { view, layout } = window.__pager
  const frame = document.querySelector(".pm-frame")
  const fdoc = frame.contentDocument
  const fwin = frame.contentWindow
  const BLOCKS = "p, h1, h2, h3, hr, [data-page-break], tr"
  const px = (v) => parseFloat(v) || 0

  const styleCache = new Map()
  const styleOf = (el, win) => {
    let s = styleCache.get(el)
    if (s) return s
    const cs = win.getComputedStyle(el)
    const bs = win.getComputedStyle(el.closest("p, h1, h2, h3, td, th, li") ?? el)
    const mark = el.closest("mark")
    s = [
      cs.fontFamily,
      cs.fontSize,
      cs.fontWeight,
      cs.fontStyle,
      cs.color,
      el.closest("u") ? "u" : "",
      el.closest(".citation") ? `cite ${cs.textDecorationLine}` : "",
      el.closest("[data-type=templateVariable]") ? `var ${cs.backgroundColor} ${cs.display}` : "",
      mark ? win.getComputedStyle(mark).backgroundColor : "",
      cs.lineHeight,
      bs.textAlign,
    ].join("|")
    styleCache.set(el, s)
    return s
  }

  /** Every run of non-space text under `root`, one entry per line box it paints in. */
  const wordsOf = (root, doc, win) => {
    const out = []
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const range = doc.createRange()
    let text = ""
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.parentElement.closest(".page-gap, .page-num")) continue
      text += n.data
      const style = styleOf(n.parentElement, win)
      for (const m of n.data.matchAll(/\S+/g)) {
        range.setStart(n, m.index)
        range.setEnd(n, m.index + m[0].length)
        const rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0)
        rects.forEach((r, i) => out.push({ t: rects.length === 1 ? m[0] : `${m[0]}#${i}`, x: r.left, r: r.right, y: r.top, b: r.bottom, style }))
      }
    }
    return { words: out, text }
  }

  const cellsOf = (tr, win) =>
    [...tr.children]
      .map((c) => {
        const r = c.getBoundingClientRect()
        const cs = win.getComputedStyle(c)
        return `${c.tagName}@${Math.round(r.left - tr.getBoundingClientRect().left)}w${Math.round(r.width)}h${Math.round(r.height)} ${cs.backgroundColor} ${cs.borderRightWidth} ${cs.borderBottomWidth} ${cs.verticalAlign}`
      })
      .join(" / ")

  const numberOf = (li) => {
    const list = li.parentElement
    const items = [...list.children].filter((c) => c.tagName === "LI")
    return list.tagName === "OL" ? String((list.start || 1) + items.indexOf(li)) : "•"
  }
  const listDepth = (el, stop) => {
    let d = 0
    for (let a = el.parentElement; a && a !== stop; a = a.parentElement) if (/^(UL|OL)$/.test(a.tagName)) d++
    return d
  }

  // A number slot: its box, the label CSS generates in it, how wide that label is drawn, and everything that places and styles it.
  const quoted = (content) => [...content.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1]).join("")
  const canvas = document.createElement("canvas").getContext("2d")
  const slot = (cs, label, text, box) => {
    canvas.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
    return {
      ...box,
      label,
      text,
      labelW: canvas.measureText(label).width,
      // Chrome computes flex-end as "flow-end" on these boxes.
      justify: /center/.test(cs.justifyContent) ? "center" : /end/.test(cs.justifyContent) ? "end" : "start",
      select: cs.userSelect,
      look: [cs.display, cs.position, cs.alignItems, cs.justifyContent, cs.fontFamily, cs.fontSize, cs.fontWeight, cs.fontStyle, cs.lineHeight, cs.letterSpacing, cs.whiteSpace, cs.color, cs.padding, cs.boxSizing].join("|"),
    }
  }
  const slotOf = (el, win) => {
    const cs = win.getComputedStyle(el)
    if (cs.display === "none") return null
    const r = el.getBoundingClientRect()
    return slot(cs, quoted(win.getComputedStyle(el, "::after").content), el.textContent, { x: r.left, y: r.top, w: r.width, h: r.height })
  }

  // ---- the editor
  const pm = view.dom.getBoundingClientRect()
  const pcs = getComputedStyle(view.dom)
  const ex0 = pm.left + px(pcs.paddingLeft)
  const starts = layout.pages.map((p) => p.start)
  const pageOf = (y) => Math.max(0, starts.findLastIndex((s) => s <= y))
  const gaps = layout.breaks.map((_, i) => [...view.dom.querySelectorAll(".page-gap")].find((g) => g.dataset.page === String(i)))
  const editor = layout.pages.map(() => ({ words: [], blocks: [], items: [], continuedItems: 0, continuedTable: false }))
  const live = wordsOf(view.dom, document, window)
  for (const w of live.words) {
    const k = pageOf((w.y + w.b) / 2 - pm.top)
    editor[k].words.push({ t: w.t, x: w.x - ex0, r: w.r - ex0, y: w.y - pm.top - starts[k], b: w.b - pm.top - starts[k], style: w.style })
  }
  for (const el of view.dom.querySelectorAll(BLOCKS)) {
    if (el.closest(".page-gap")) continue
    const r = el.getBoundingClientRect()
    const k = pageOf(r.top - pm.top + TOL)
    const inside = el.tagName === "P" ? gaps.filter((g) => g && el.contains(g)) : []
    const tag = el.tagName === "DIV" ? "BREAK" : el.tagName
    editor[k].blocks.push({ tag, x: r.left - ex0, y: r.top - pm.top - starts[k], w: r.width, h: inside.length ? null : r.height, cells: el.tagName === "TR" ? cellsOf(el, window) : "" })
    for (const g of inside) {
      const i = Number(g.dataset.page) + 1
      editor[i].blocks.push({ tag, x: r.left - ex0, y: g.getBoundingClientRect().bottom - pm.top - starts[i], w: r.width, h: null, cells: "" })
    }
  }
  for (const li of view.dom.querySelectorAll("li")) {
    const k = pageOf(li.getBoundingClientRect().top - pm.top + TOL)
    editor[k].items.push(`${numberOf(li)} d${listDepth(li, view.dom)} ${getComputedStyle(li).listStyleType}`)
  }
  gaps.forEach((g, i) => {
    if (!g) return
    for (let a = g.parentElement; a && a !== view.dom; a = a.parentElement) if (a.tagName === "LI") editor[i + 1].continuedItems++
    editor[i + 1].continuedTable = g.tagName === "TR"
  })

  // Every number the editor shows, on the page whose sheet it is drawn in: the gaps' slots, and the stack's two (page 1's header, the last page's footer).
  const g = layout.geometry
  const stack = view.dom.parentElement
  const sr = stack.getBoundingClientRect()
  const sheetTops = starts.map((s) => pm.top + s - g.top - g.header)
  const shown = [...view.dom.querySelectorAll(".gap-num")].map((el) => slotOf(el, window))
  for (const pseudo of ["::before", "::after"]) {
    const cs = getComputedStyle(stack, pseudo)
    if (cs.display !== "none" && cs.content !== "none") shown.push(slot(cs, quoted(cs.content), "", { x: sr.left + px(cs.left), y: sr.top + px(cs.top), w: px(cs.width), h: px(cs.height) }))
  }
  editor.forEach((e) => (e.nums = []))
  for (const n of shown.filter(Boolean)) {
    const k = Math.max(0, sheetTops.findLastIndex((t) => t <= n.y + n.h / 2))
    editor[k].nums.push({ ...n, x: n.x - pm.left, y: n.y - sheetTops[k] })
  }
  const numberText = [...view.dom.querySelectorAll(".gap-num")].map((n) => n.textContent).join("")

  // ---- the preview
  const sheets = [...fdoc.querySelectorAll(".sheet")].map((sheet, k) => {
    const r = sheet.getBoundingClientRect()
    const cs = fwin.getComputedStyle(sheet)
    const x0 = r.left + px(cs.paddingLeft)
    const y0 = r.top + px(cs.paddingTop)
    const { words, text } = wordsOf(sheet, fdoc, fwin)
    const blocks = [...sheet.querySelectorAll(BLOCKS)].map((el) => {
      const b = el.getBoundingClientRect()
      return { tag: el.tagName === "DIV" ? "BREAK" : el.tagName, x: b.left - x0, y: b.top - y0, w: b.width, h: b.height, cells: el.tagName === "TR" ? cellsOf(el, fwin) : "" }
    })
    const lis = [...sheet.querySelectorAll("li")]
    const nums = [...sheet.querySelectorAll(".page-num")].map((n) => slotOf(n, fwin)).filter(Boolean).map((n) => ({ ...n, x: n.x - r.left, y: n.y - r.top }))
    const first = sheet.firstElementChild
    let opener = first
    while (opener && /^(UL|OL|LI)$/.test(opener.tagName)) opener = opener.firstElementChild
    const tables = [...sheet.querySelectorAll(".tableWrapper")].map((wrap) => {
      const table = wrap.querySelector("table")
      const cells = [...(table.querySelector("tr")?.children ?? [])]
      return {
        continued: wrap.classList.contains("table-continued"),
        border: px(fwin.getComputedStyle(table).borderTopWidth),
        shadow: cells.length > 0 && cells.every((c) => fwin.getComputedStyle(c).boxShadow !== "none"),
      }
    })
    return {
      words: words.map((w) => ({ t: w.t, x: w.x - x0, r: w.r - x0, y: w.y - y0, b: w.b - y0, style: w.style })),
      text,
      blocks,
      items: lis.filter((li) => !li.classList.contains("li-continued")).map((li) => `${numberOf(li)} d${listDepth(li, sheet)} ${fwin.getComputedStyle(li).listStyleType}`),
      continuedItems: lis.filter((li) => li.classList.contains("li-continued")).length,
      continuedShown: lis.filter((li) => li.classList.contains("li-continued") && fwin.getComputedStyle(li).listStyleType !== "none").length,
      tables,
      nums,
      width: r.width,
      height: r.height,
      contentW: r.width - px(cs.paddingLeft) - px(cs.paddingRight),
      contentH: r.height - px(cs.paddingTop) - px(cs.paddingBottom),
      overflow: cs.overflow,
      openerTop: opener && opener !== sheet.querySelector(".page-num") ? opener.getBoundingClientRect().top - y0 : null,
      openerMargin: opener ? fwin.getComputedStyle(opener).marginTop : null,
      openerTag: opener?.tagName ?? null,
    }
  })

  return {
    geometry: layout.geometry,
    fills: layout.pages.map((p) => p.fill),
    editor,
    editorText: live.text,
    numberText,
    sheets,
    html: frame.srcdoc,
    lang: fdoc.querySelectorAll("[lang]").length + view.dom.querySelectorAll("[lang]").length,
  }
}

const near = (a, b) => Math.abs(a - b) <= TOL

/** What differs between the editor's pages and the sheets, as short strings by aspect. */
function compare(m) {
  const out = { pages: [], text: [], position: [], style: [], blocks: [], fit: [], tops: [], lists: [], tables: [], numbers: [] }
  const { editor, sheets, geometry: g, fills } = m
  const pn = g.pageNumber
  const numbered = pn.show && pn.position != null
  if (g.header !== (numbered && pn.position === "TOP" ? NUMBER_BAND : 0) || g.footer !== (numbered && pn.position === "BOTTOM" ? NUMBER_BAND : 0)) out.numbers.push(`bands ${g.header} above and ${g.footer} below for ${JSON.stringify(pn)}`)
  if (g.contentH !== SHEET_H - g.top - g.bottom - (numbered ? NUMBER_BAND : 0) || g.contentW !== SHEET_W - g.left - g.right) out.numbers.push(`the text area is ${g.contentW}×${g.contentH}`)
  if (m.numberText !== "") out.numbers.push(`number slots hold text: ${JSON.stringify(m.numberText)}`)
  if (editor.length !== sheets.length) out.pages.push(`${sheets.length} sheets, ${editor.length} editor pages`)
  if (sheets.map((s) => s.text).join("") !== m.editorText) out.text.push("the sheets' text, joined, is not the document's text")
  const oversized = []
  for (let k = 0; k < Math.min(editor.length, sheets.length); k++) {
    const [e, s] = [editor[k], sheets[k]]
    const at = `sheet ${k + 1}`
    const [ew, sw] = [e.words.map((w) => w.t), s.words.map((w) => w.t)]
    if (ew.join(" ") !== sw.join(" ")) {
      const i = ew.findIndex((t, j) => t !== sw[j])
      const j = i < 0 ? ew.length : i
      out.text.push(`${at}: ${sw.length} words, editor ${ew.length}; first difference at word ${j}: printed ${JSON.stringify(sw.slice(j, j + 4).join(" "))}, editor ${JSON.stringify(ew.slice(j, j + 4).join(" "))}`)
    } else {
      const moved = e.words.findIndex((w, i) => !near(w.x, s.words[i].x) || !near(w.y, s.words[i].y) || !near(w.b, s.words[i].b))
      if (moved >= 0) {
        const [a, b] = [e.words[moved], s.words[moved]]
        const n = e.words.filter((w, i) => !near(w.x, s.words[i].x) || !near(w.y, s.words[i].y) || !near(w.b, s.words[i].b)).length
        out.position.push(`${at}: ${n} of ${ew.length} words moved; first ${JSON.stringify(a.t)} editor (${a.x.toFixed(2)}, ${a.y.toFixed(2)}) printed (${b.x.toFixed(2)}, ${b.y.toFixed(2)})`)
      }
      const restyled = e.words.findIndex((w, i) => w.style !== s.words[i].style)
      if (restyled >= 0) out.style.push(`${at}: ${JSON.stringify(e.words[restyled].t)} editor ${e.words[restyled].style} printed ${s.words[restyled].style}`)
    }
    if (e.blocks.map((b) => b.tag).join() !== s.blocks.map((b) => b.tag).join()) out.blocks.push(`${at}: blocks ${s.blocks.map((b) => b.tag).join()} editor ${e.blocks.map((b) => b.tag).join()}`)
    else {
      const bad = e.blocks.findIndex((b, i) => {
        const p = s.blocks[i]
        return !near(b.x, p.x) || !near(b.y, p.y) || !near(b.w, p.w) || (b.h != null && !near(b.h, p.h)) || b.cells !== p.cells
      })
      if (bad >= 0) {
        const [a, b] = [e.blocks[bad], s.blocks[bad]]
        out.blocks.push(`${at}: block ${bad} ${a.tag} editor x ${a.x.toFixed(2)} y ${a.y.toFixed(2)} w ${a.w.toFixed(2)} h ${a.h?.toFixed(2)} ${a.cells} printed x ${b.x.toFixed(2)} y ${b.y.toFixed(2)} w ${b.w.toFixed(2)} h ${b.h.toFixed(2)} ${b.cells}`)
      }
    }
    // A page the editor itself overfills (a block taller than a page) cannot fit a sheet either.
    const over = fills[k] > g.contentH + TOL
    if (over) oversized.push(k + 1)
    const bottom = Math.max(0, ...s.blocks.map((b) => b.y + b.h))
    if (bottom > s.contentH + TOL) out.fit.push(`${at}: content ends ${(bottom - s.contentH).toFixed(2)}px past the content box`)
    // The editor's text area is the same box: nothing starts above it or, on a page that is not overfull, ends below it, so nothing is in a number's band.
    const stray = e.blocks.find((b) => b.y < -TOL || (!over && b.h != null && b.y + b.h > g.contentH + TOL))
    if (stray) out.fit.push(`${at}: editor block ${stray.tag} spans ${stray.y.toFixed(2)} to ${(stray.y + stray.h).toFixed(2)} of a ${g.contentH}px text area`)
    if (s.overflow !== "visible") out.fit.push(`${at}: overflow ${s.overflow} could clip a line`)
    if (!near(s.width, SHEET_W) || (over ? s.height < SHEET_H : !near(s.height, SHEET_H)) || !near(s.contentW, g.contentW) || (!over && !near(s.contentH, g.contentH))) out.fit.push(`${at}: sheet ${s.width}×${s.height}, content ${s.contentW}×${s.contentH}`)
    if (k > 0 && s.openerTop != null && (!near(s.openerTop, s.openerTag === "DIV" ? s.openerTop : 0) || s.openerMargin !== "0px")) out.tops.push(`${at}: first block ${s.openerTag} at ${s.openerTop.toFixed(2)} with margin-top ${s.openerMargin}`)
    if (k === 0 && e.blocks[0] && s.blocks[0] && !near(e.blocks[0].y, s.blocks[0].y)) out.tops.push(`sheet 1: first block at ${s.blocks[0].y}, editor ${e.blocks[0].y}`)
    if (e.items.join() !== s.items.join()) {
      const i = e.items.findIndex((t, j) => t !== s.items[j])
      out.lists.push(`${at}: item ${i} printed ${s.items[i]}, editor ${e.items[i]} (${s.items.length} printed, ${e.items.length} on screen)`)
    }
    if (e.continuedItems !== s.continuedItems) out.lists.push(`${at}: ${s.continuedItems} continued items, editor ${e.continuedItems}`)
    if (s.continuedShown) out.lists.push(`${at}: ${s.continuedShown} continued items show a marker`)
    const continued = s.tables.filter((t) => t.continued).length
    if (continued !== (e.continuedTable ? 1 : 0)) out.tables.push(`${at}: ${continued} continued tables, editor ${e.continuedTable ? 1 : 0}`)
    s.tables.forEach((t, i) => {
      if (t.continued ? !(t.shadow && t.border === 0) : !(t.border > 0 && !t.shadow)) out.tables.push(`${at}: table ${i} ${t.continued ? "continued" : "whole"} has border-top ${t.border} and ${t.shadow ? "a" : "no"} top line on its first row`)
    })
    // The number: the label this page should read, once in the editor and once on the sheet, in the reserved band, drawn alike, over no word.
    const want = !numbered || (k === 0 && !pn.showOnFirstPage) ? null : pn.showCount ? `${k + 1} of ${editor.length}` : String(k + 1)
    const box = { x: g.left, y: pn.position === "TOP" ? g.top : g.top + Math.max(fills[k], g.contentH), w: g.contentW, h: NUMBER_BAND }
    const justify = pn.alignment === "CENTER" ? "center" : pn.alignment === "RIGHT" ? "end" : "start"
    for (const [where, nums, words] of [["editor", e.nums, e.words], ["printed", s.nums, s.words]]) {
      if (nums.length !== (want == null ? 0 : 1)) {
        out.numbers.push(`${at}: ${where} shows ${nums.length} numbers (${nums.map((n) => n.label).join(", ")}), expected ${want ?? "none"}`)
        continue
      }
      const n = nums[0]
      if (!n) continue
      if (n.label !== want || n.text !== "" || n.select !== "none" || n.justify !== justify) out.numbers.push(`${at}: ${where} label ${JSON.stringify(n.label)} text ${JSON.stringify(n.text)} select ${n.select} ${n.justify}, expected ${JSON.stringify(want)} ${justify}`)
      if (!near(n.x, box.x) || !near(n.y, box.y) || !near(n.w, box.w) || !near(n.h, box.h)) out.numbers.push(`${at}: ${where} number box ${n.x.toFixed(2)},${n.y.toFixed(2)} ${n.w.toFixed(2)}×${n.h.toFixed(2)}, band ${box.x},${box.y} ${box.w}×${box.h}`)
      // The label's own box in its band (the whole band), in the text area's coordinates.
      const left = n.x - g.left + (justify === "center" ? (n.w - n.labelW) / 2 : justify === "end" ? n.w - n.labelW : 0)
      const top = n.y - g.top - g.header
      const hit = words.find((w) => w.x < left + n.labelW && w.r > left && w.y < top + n.h && w.b > top)
      if (hit) out.numbers.push(`${at}: ${where} number over the word ${JSON.stringify(hit.t)}`)
    }
    const [a, b] = [e.nums[0], s.nums[0]]
    if (a && b && (!near(a.x, b.x) || !near(a.y, b.y) || !near(a.w, b.w) || !near(a.h, b.h) || !near(a.labelW, b.labelW) || a.look !== b.look)) out.numbers.push(`${at}: editor number at ${a.x.toFixed(2)},${a.y.toFixed(2)} ${a.look}; printed at ${b.x.toFixed(2)},${b.y.toFixed(2)} ${b.look}`)
  }
  return { out, oversized }
}

export function makePrintCheck({ browser, page, port, ok }) {
  let tab = null
  let html = ""
  const pdf = async (name) => {
    if (!tab) {
      tab = await browser.newPage()
      await tab.setViewport({ width: SHEET_W, height: SHEET_H })
      await tab.setRequestInterception(true)
      tab.on("request", (r) => (r.url().endsWith("/__print") ? r.respond({ contentType: "text/html; charset=utf-8", body: html }) : r.continue()))
    }
    await tab.goto(`http://localhost:${port}/__print`, { waitUntil: "load" })
    await tab.evaluate(() => document.fonts.ready)
    await tab.emulateMediaType("print")
    const tops = await tab.evaluate(() => [...document.querySelectorAll(".sheet")].map((s) => [s.getBoundingClientRect().top + scrollY, s.getBoundingClientRect().height]))
    await tab.emulateMediaType()
    const client = await tab.createCDPSession()
    const { data } = await client.send("Page.printToPDF", {
      preferCSSPageSize: true,
      paperWidth: 8.27,
      paperHeight: 11.69,
      marginTop: 0,
      marginBottom: 0,
      marginLeft: 0,
      marginRight: 0,
      printBackground: true,
    })
    await client.detach()
    if (PDF_DIR) {
      mkdirSync(PDF_DIR, { recursive: true })
      writeFileSync(join(PDF_DIR, `${name.replace(/[^\w]+/g, "-")}.pdf`), Buffer.from(data, "base64"))
    }
    const raw = Buffer.from(data, "base64").toString("latin1")
    const boxes = [...raw.matchAll(/\/MediaBox\s*\[\s*([\d.\s]+)\]/g)].map((x) => x[1].trim().split(/\s+/).map(Number))
    return { pages: (raw.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length, boxes, tops }
  }

  /** `prefix` names the editor state; one line per aspect. Returns what it measured. */
  return async function checkPrint(prefix) {
    await page.bringToFront()
    await page.evaluate(() => {
      window.__printFocus = document.activeElement
      document.querySelector(".print-preview").click()
    })
    await page.waitForSelector("#print-modal:not(.pm-loading)")
    const m = await page.evaluate(async (fn) => {
      await document.querySelector(".pm-frame").contentDocument.fonts.ready
      return new Function(`const TOL = 0.5; return (${fn})()`)()
    }, measure.toString())
    await page.evaluate(() => {
      document.querySelector(".pm-actions button:last-child").click()
      window.__printFocus?.focus?.()
    })
    html = m.html
    const { out, oversized } = compare(m)
    const n = m.sheets.length
    const first = (list) => list.slice(0, 2).join("; ")
    const p = `print (${prefix}): `
    ok(out.pages.length === 0, `${p}${n} sheets for ${m.editor.length} editor pages`, first(out.pages))
    ok(out.text.length === 0, `${p}every sheet holds its page's text, in order (${m.sheets.reduce((s, x) => s + x.words.length, 0)} words)`, first(out.text))
    ok(out.position.length === 0 && out.text.length === 0, `${p}every word sits where the editor shows it on its page`, first(out.position))
    ok(out.style.length === 0, `${p}every word keeps its font, marks, line height and alignment`, first(out.style))
    ok(out.blocks.length === 0, `${p}every block box and table cell matches the editor's`, first(out.blocks))
    ok(out.fit.length === 0, `${p}no sheet overflows its content box${oversized.length ? ` (page ${oversized.join(", ")} overfull in the editor: its sheet grows)` : ""}`, first(out.fit))
    ok(out.tops.length === 0, `${p}no space before at a sheet's top after the first`, first(out.tops))
    ok(out.lists.length === 0, `${p}list markers and numbers as on screen, continued items unmarked`, first(out.lists))
    ok(out.tables.length === 0, `${p}a continued table redraws its top line, no other table has two`, first(out.tables))
    const pn = m.geometry.pageNumber
    const mode = pn.show && pn.position ? `${pn.position} ${pn.alignment ?? "LEFT"}${pn.showCount ? ", k of N" : ""}${pn.showOnFirstPage ? "" : ", none on page 1"}: every page's number is in its ${NUMBER_BAND}px band, the same label at the same place in the editor and on the sheet, over no word, not text` : "off: no number in the editor or on a sheet, no band reserved"
    ok(out.numbers.length === 0, `${p}page numbers ${mode}`, first(out.numbers))
    ok(m.lang === 0, `${p}no lang attribute anywhere`)
    const printed = await pdf(prefix)
    // An overfull page prints on as many sheets of paper as its content needs, each with the margins.
    const paper = m.fills.reduce((sum, fill) => sum + Math.max(1, Math.ceil((fill - TOL) / m.geometry.contentH)), 0)
    ok(oversized.length ? printed.pages >= paper && printed.pages <= paper + oversized.length : printed.pages === n, `${p}PDF has ${printed.pages} pages for ${n} sheets${oversized.length ? ` (${paper} needed)` : ""}`, `${paper} expected`)
    // Chrome writes A4 as 594.96 × 841.92pt (whole 300dpi dots).
    ok(printed.boxes.length > 0 && printed.boxes.every((b) => near(b[2], A4_PT[0]) && near(b[3], A4_PT[1])), `${p}every PDF page is A4`, JSON.stringify(printed.boxes[0]))
    const overlap = printed.tops.findIndex(([top], k) => k > 0 && top < printed.tops[k - 1][0] + printed.tops[k - 1][1] - TOL)
    ok(overlap < 0 && (oversized.length > 0 || printed.tops.every(([top, h], k) => near(top, k * PRINT_SHEET_H) && near(h, PRINT_SHEET_H))), `${p}in print media every sheet is ${PRINT_SHEET_H}px, no taller than the paper, none over another`, JSON.stringify(printed.tops.slice(0, 4)))
    return { m, out, oversized, printed }
  }
}
