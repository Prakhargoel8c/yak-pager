/**
 * Pretext vs DOM (npm run build && npm run pretext-compare): measures every
 * block both ways in a real browser, on the seeds, stress blocks, Indic
 * text, Kruti Dev, margins, tables and lists, and fails on any height (to
 * 0.5px) or split candidate that differs. Requires google-chrome on PATH
 * (or CHROME=/path/to/chrome); PORT picks the preview port.
 */
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import puppeteer from "puppeteer-core"
import { makePrintCheck } from "./print-check.mjs"

const INDIC = JSON.parse(readFileSync(new URL("./indic-samples.json", import.meta.url), "utf8"))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const PORT = process.env.PORT ?? "4180"
const server = spawn("npx", ["vite", "preview", "--port", PORT, "--strictPort"], { stdio: "ignore", detached: true })
await sleep(1500)
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-gpu"],
})
let failures = 0
try {
  const page = await browser.newPage()
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: "networkidle0" })
  await sleep(1200)

  // Every state measured below is also cut and printed (print-check.mjs): one line per state.
  const printResults = []
  const runPrintCheck = makePrintCheck({ browser, page, port: PORT, ok: (cond, label, detail = "") => printResults.push({ cond, label, detail }) })
  const checkPrint = async (label) => {
    printResults.length = 0
    await runPrintCheck(label)
    const bad = printResults.filter((x) => !x.cond)
    console.log(`  ${bad.length === 0 ? "✓" : "✗"} ${label}: print matches the editor (${printResults.length} checks)`)
    for (const x of bad) console.log(`      ✗ ${x.label}  — ${x.detail}`)
    failures += bad.length
  }

  // Split tops are judged against the browser itself (the paragraph cloned
  // and cut at the split), since the DOM path's half-leading assumption is
  // off on lines with a larger or second font. Extra Pretext candidates
  // inside a whitespace-free token are expected and only listed.
  const report = async (label) => {
    const { compared, diffs } = await page.evaluate(() => {
      const { view } = window.__pager
      const result = window.__pager.compareWithDom()
      const host = document.createElement("div")
      host.className = "ProseMirror"
      host.style.cssText = `position:absolute;visibility:hidden;top:0;left:0;box-sizing:border-box;width:${view.dom.getBoundingClientRect().width}px`
      host.style.fontFamily = getComputedStyle(view.dom).fontFamily
      document.getElementById("paper").append(host)
      for (const d of result.diffs) {
        const pretext = new Map((d.pretext.splitCandidates ?? []).map((s) => [s.pos, s.height]))
        d.truth = {}
        d.sameLine = {}
        /** The block cloned and cut at `pos`: as tall as the lines above `pos` when a line starts there, a line taller when `pos` is inside one. */
        const cutAt = (s) => {
          const original = view.nodeDOM(d.offset)
          const clone = original.cloneNode(true)
          // What the block inherits where it sits: a list item may set its own font.
          host.style.fontFamily = getComputedStyle(original.parentElement).fontFamily
          host.style.fontSize = getComputedStyle(original.parentElement).fontSize
          clone.style.width = `${original.getBoundingClientRect().width}px`
          clone.querySelectorAll(".page-gap").forEach((g) => g.remove())
          clone.style.marginTop = ""
          host.replaceChildren(clone)
          const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT)
          let seen = 0
          // An inline atom is one document position, whatever text it shows.
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const atom = n.parentElement.closest("[data-atom]")
            const size = atom ? 1 : n.data.length
            if (seen + size >= s.pos && !(atom && seen + size > s.pos)) {
              const cut = document.createRange()
              if (atom) cut.setStartAfter(atom)
              else cut.setStart(n, s.pos - seen)
              cut.setEndAfter(clone.lastChild)
              cut.deleteContents()
              break
            }
            if (atom && seen === s.pos) {
              const cut = document.createRange()
              cut.setStartBefore(atom)
              cut.setEndAfter(clone.lastChild)
              cut.deleteContents()
              break
            }
            seen += size
          }
          return clone.getBoundingClientRect().height - parseFloat(getComputedStyle(clone).paddingBottom)
        }
        for (const s of d.dom.splitCandidates ?? []) {
          if (pretext.has(s.pos)) {
            if (Math.abs(pretext.get(s.pos) - s.height) >= 0.5) d.truth[s.pos] = cutAt(s)
            continue
          }
          // The DOM path takes a token wrapped across two lines as a word of the first, so the line it starts is seen from its next word on. Pretext's start for that line is put to the browser.
          const start = (d.pretext.splitCandidates ?? []).find((q) => q.pos < s.pos && Math.abs(q.height - s.height) < 0.5)
          if (start) d.sameLine[s.pos] = { pos: start.pos, top: cutAt(start) }
        }
      }
      host.remove()
      return result
    })
    const problems = []
    const notes = []
    for (const d of diffs) {
      const where = `#${d.index} ${d.type} "${d.text.slice(0, 50)}…"`
      if (Math.abs(d.dom.height - d.pretext.height) >= 0.5) {
        problems.push(`${where}: height dom ${d.dom.height.toFixed(2)} / pretext ${d.pretext.height.toFixed(2)}`)
        continue
      }
      const pt = new Map((d.pretext.splitCandidates ?? []).map((s) => [s.pos, s.height]))
      const dom = d.dom.splitCandidates ?? []
      let domOff = 0
      for (const s of dom) {
        const line = d.sameLine[s.pos]
        if (!pt.has(s.pos) && line && Math.abs(line.top - s.height) < 0.5) notes.push(`${where}: the DOM path starts the line at ${s.pos}, inside it; the browser starts it at ${line.pos}, inside a token, where Pretext does`)
        else if (!pt.has(s.pos)) problems.push(`${where}: DOM line start at ${s.pos} (top ${s.height}px) missing from Pretext`)
        else if (d.truth[s.pos] === undefined) continue
        else if (Math.abs(pt.get(s.pos) - d.truth[s.pos]) >= 0.5) problems.push(`${where}: line at ${s.pos} top ${d.truth[s.pos]} / pretext ${pt.get(s.pos)}`)
        else domOff++
      }
      if (domOff) notes.push(`${where}: ${domOff} line top(s) where the DOM path is off and Pretext matches the browser`)
      const domPos = new Set(dom.map((s) => s.pos))
      const extra = (d.pretext.splitCandidates ?? []).filter((s) => !domPos.has(s.pos))
      if (extra.length) notes.push(`${where}: ${extra.length} line start(s) inside a token only Pretext finds, at ${extra.map((s) => s.pos).join(", ")}`)
    }
    console.log(`${problems.length === 0 ? "  ✓" : "  ✗"} ${label}: ${compared} blocks, ${problems.length} disagreement(s)`)
    for (const line of problems) console.log(`      ✗ ${line}`)
    for (const line of notes) console.log(`      · ${line}`)
    failures += problems.length
    await checkPrint(label)
  }

  console.log("— seed document")
  await report("seed")

  console.log("— stress blocks")
  await page.evaluate(() => {
    const { view } = window.__pager
    const { schema } = view.state
    const t = (s, ...marks) => schema.text(s, marks)
    const strong = schema.marks.strong.create()
    const em = schema.marks.em.create()
    const size = (px) => schema.marks.fontSize.create({ size: px })
    const mono = schema.marks.fontFamily.create({ family: '"Courier New", Courier, monospace' })
    const p = (attrs, ...content) => schema.nodes.paragraph.create(attrs, content)
    const br = () => schema.nodes.hard_break.create()
    const h = (level, ...content) => schema.nodes.heading.create({ level }, content)
    const long = "Pneumonoultramicroscopicsilicovolcanoconiosis".repeat(3)
    const blocks = [
      p(null, t(`A word longer than the column: ${long} and then ordinary words continue after it for a while.`)),
      p(null, t("Order available at https://example.org/orders/2026/11/a-very-long-path-segment-without-any-spaces-at-all/final.pdf for reference.")),
      p(null, t("First line"), br(), t("second line after a hard break"), br(), br(), t("after an empty line")),
      p(null, t("Ends with a hard break"), br()),
      p(null),
      p(null, t("Normal text, then "), t("much larger text", size(28)), t(" back to normal, and "), t("tiny", size(10)), t(" text that keeps wrapping across several lines so the taller line sits in the middle of the paragraph rather than at its start or end.")),
      p(null, t("Bold ", strong), t("and italic ", em), t("and both together ", strong, em), t("mixed into one long sentence that has to wrap at least twice in the column so that each style lands at a line edge somewhere.".repeat(2))),
      h(1, t("A heading with "), t("emphasis", em), t(" that is long enough to wrap onto a second line in the column")),
      h(3, t("Strong inside a semibold heading", strong)),
      p({ align: "justify" }, t("Justified text stretches the spaces on every line but the last, and it should not change where any line breaks, which is exactly what this paragraph checks against the browser. ".repeat(3))),
      p(null, t("Every word of this paragraph is in a second font and a larger size, so no line holds a word in the document's own font at that size. ".repeat(2), size(28), mono)),
      p(null, t("A second font at a smaller size, ", size(11), mono), t("then at a larger one, wrapping over several lines of the column with no other text between.", size(22), mono)),
      p(null, t("Spaces   kept   by   pre-wrap,    several   in   a   row,   between   words   that   wrap   across   the   column   edge   more   than   once   here.")),
    ]
    const tr = view.state.tr.insert(view.state.doc.content.size, blocks)
    view.dispatch(tr)
  })
  await sleep(600)
  await report("seed + stress blocks")

  console.log("— Indic and mixed-script blocks")
  await page.evaluate((samples) => {
    const { view } = window.__pager
    const { schema } = view.state
    const t = (s, ...marks) => schema.text(s, marks)
    const strong = schema.marks.strong.create()
    const em = schema.marks.em.create()
    const size = (px) => schema.marks.fontSize.create({ size: px })
    const p = (attrs, ...content) => schema.nodes.paragraph.create(attrs, content)
    const br = () => schema.nodes.hard_break.create()
    const h = (level, ...content) => schema.nodes.heading.create({ level }, content)
    const [hi1, hi2] = samples.hi
    const [ml1] = samples.ml
    const [ta1] = samples.ta
    const blocks = [
      ...Object.values(samples).flat().map((text) => p(null, t(text))),
      h(1, t("उच्च न्यायालय, दिल्ली — रिट याचिका (सिविल) संख्या 4821/2025 में आदेश")),
      h(2, t("ഹൈക്കോടതി ഉത്തരവ് "), t("(കേരളം)", em)),
      h(3, t("சென்னை உயர் நீதிமன்றம்", strong)),
      p(null, t(hi1.slice(0, 60), strong), t(hi1.slice(60, 140)), t(hi1.slice(140), em)),
      p(null, t(hi2.slice(0, 50)), t(hi2.slice(50, 90), size(26)), t(hi2.slice(90))),
      p(null, t(ml1.slice(0, 80)), br(), t(ml1.slice(80)), br(), br(), t(ta1)),
      p({ align: "justify" }, t(hi1 + " " + hi2)),
    ]
    view.dispatch(view.state.tr.insert(view.state.doc.content.size, blocks))
  }, INDIC)
  await sleep(600)
  await report("seed + stress + Indic blocks")

  const check = (ok, label, detail = "") => {
    console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`)
    if (!ok) failures++
  }
  // Web fonts load when text first uses them; wait for the full re-measure that triggers.
  const open = async (query) => {
    await page.goto(`http://localhost:${PORT}/${query}`, { waitUntil: "networkidle0" })
    await page.evaluate(() => Promise.all([document.fonts.load('16px "Kruti Dev"'), document.fonts.load("16px Gayathri", "മ")]))
    await sleep(1200)
  }
  const editorFont = () => page.evaluate(() => getComputedStyle(window.__pager.view.dom).fontFamily)
  const fontSelect = () => page.evaluate(() => document.querySelector(".font-select").value)
  const select = (from, to = from) =>
    page.evaluate(([from, to]) => {
      const { view } = window.__pager
      const sel = view.state.selection.constructor.create(view.state.doc, from, to)
      view.dispatch(view.state.tr.setSelection(sel))
      view.focus()
    }, [from, to])
  const endOfParagraph = (nth) =>
    page.evaluate((nth) => {
      let k = 0, at = null
      window.__pager.view.state.doc.forEach((node, offset) => {
        if (node.type.name === "paragraph" && k++ === nth) at = offset + node.nodeSize - 1
      })
      return at
    }, nth)
  /** The first text run with (or without) a fontFamily mark. */
  const run = (marked) =>
    page.evaluate((marked) => {
      let at = null
      window.__pager.view.state.doc.descendants((n, pos) => {
        if (at === null && n.isText && n.text.trim().length > 3 && n.marks.some((m) => m.type.name === "fontFamily") === marked) at = [pos, pos + n.nodeSize]
      })
      return at
    }, marked)

  console.log("— switching to a web font from the language menu")
  // The first pass after the switch measures in the fallback font; the full
  // pass the font load triggers must drop those widths and line boxes.

  await page.goto(`http://localhost:${PORT}/`, { waitUntil: "networkidle0" })
  await sleep(800)
  await page.select('select[title="Document language"]', "hi")
  await page.evaluate(() => document.fonts.load('16px "Kruti Dev"'))
  await sleep(1200)
  const switched = await page.evaluate(() => ({
    breaks: window.__pager.layout.breaks.map((b) => b.pos),
    full: window.__pager.reflows.some((r) => r.fullRecompute),
  }))
  check(switched.full, "a font load runs a full re-measure")
  await report("Kruti Dev via the language menu")
  await open("?lang=hi")
  const directHi = await page.evaluate(() => window.__pager.layout.breaks.map((b) => b.pos))
  check(JSON.stringify(switched.breaks) === JSON.stringify(directHi), "same page breaks as loading ?lang=hi directly", `menu ${JSON.stringify(switched.breaks)} direct ${JSON.stringify(directHi)}`)


  console.log("— Hindi seed in Kruti Dev")
  await open("?lang=hi")
  const family = await editorFont()
  check(/^"?Kruti Dev"?,/.test(family), "the document's font is Kruti Dev (doc attr)", family)
  await report("Kruti Dev seed")

  console.log("— print preview of the Kruti Dev document")
  await page.$eval(".print-preview", (el) => el.click())
  await page.waitForSelector("#print-modal:not(.pm-loading)")
  const print = await page.evaluate(async () => {
    const { view, layout } = window.__pager
    const doc = view.state.doc
    const frame = document.querySelector(".pm-frame").contentDocument
    await frame.fonts.ready
    const sheets = [...frame.querySelectorAll(".sheet")]
    const bounds = [0, ...layout.breaks.map((b) => b.pos), doc.content.size]
    const fonts = [...frame.fonts].map((f) => `${f.family}:${f.status}`)
    const textMismatch = []
    const outside = []
    sheets.forEach((sheet, k) => {
      const blocks = [...sheet.children].filter((el) => !el.classList.contains("page-num"))
      const printed = blocks.map((el) => el.textContent).join("")
      const expected = doc.textBetween(bounds[k], bounds[k + 1], "", "")
      if (printed !== expected) textMismatch.push(k)
      const cs = getComputedStyle(sheet)
      const r = sheet.getBoundingClientRect()
      const top = r.top + parseFloat(cs.paddingTop)
      const bottom = r.bottom - parseFloat(cs.paddingBottom)
      const walker = frame.createTreeWalker(sheet, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (n.parentElement.closest(".page-num") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      })
      const range = frame.createRange()
      while (walker.nextNode()) {
        range.selectNodeContents(walker.currentNode)
        for (const rr of range.getClientRects()) {
          if (rr.height > 0 && (rr.top < top - 0.5 || rr.bottom > bottom + 0.5)) outside.push(`sheet ${k + 1}: ${walker.currentNode.data.slice(0, 20)}`)
        }
      }
    })
    const latin = frame.querySelector('.sheet span[style*="Georgia"]')
    return {
      sheets: sheets.length,
      pages: layout.pages.length,
      family: getComputedStyle(sheets[0]).fontFamily,
      latinFamily: latin ? getComputedStyle(latin).fontFamily : null,
      fonts,
      textMismatch,
      outside,
    }
  })
  check(print.sheets === print.pages, "one printed sheet per layout page", `${print.sheets} sheets, ${print.pages} pages`)
  check(/^"?Kruti Dev"?,/.test(print.family), "the print document is in Kruti Dev", print.family)
  check(print.fonts.some((f) => /Kruti Dev:loaded/.test(f)), "Kruti Dev is loaded in the print document", print.fonts.join(" "))
  check(print.latinFamily != null && /^Georgia,/.test(print.latinFamily), "a Latin run prints in Georgia", print.latinFamily ?? "no Latin run")
  check(print.textMismatch.length === 0, "every sheet holds the text between the editor's breaks", `mismatch on sheets ${print.textMismatch.join(", ")}`)
  check(print.outside.length === 0, "every printed line sits inside its sheet's writable area", print.outside.slice(0, 3).join("; "))
  await page.keyboard.press("Escape")

  console.log("— font dropdown")
  const latin = await run(true)
  const krutiRun = await run(false)
  await select(krutiRun[0] + 1)
  check((await fontSelect()) === "kruti", "cursor in Kruti Dev text reads Kruti Dev", await fontSelect())
  await select(latin[0] + 1)
  check((await fontSelect()) === "georgia", "cursor in an English run reads Georgia", await fontSelect())
  await select(Math.min(krutiRun[0], latin[0]), Math.max(krutiRun[1], latin[1]))
  check((await fontSelect()) === "mixed", "a selection over both reads Mixed fonts", await fontSelect())

  console.log("— typing in Kruti Dev")
  // A Kruti Dev user types ASCII on a Kruti keyboard layout, plus a few non-ASCII keys (Ã, ¡, ±).
  const typed = await page.evaluate(() => {
    let source = ""
    window.__pager.view.state.doc.descendants((n) => {
      if (n.isText && !n.marks.length && source.length < 400) source += n.text
    })
    return source.slice(0, 400)
  })
  check(typed.length === 400, "found 400 characters of Kruti Dev text to type", `${typed.length}`)
  check(await page.evaluate(() => window.__pager.view.dom.getAttribute("spellcheck") === "false"), "spellcheck is off in a Kruti Dev document")
  await select(await endOfParagraph(8))
  await page.keyboard.press("Enter")
  await page.keyboard.type(typed)
  const typedFamily = await page.evaluate((text) => {
    const p = [...document.querySelectorAll(".ProseMirror > p")].find((el) => el.textContent.startsWith(text.slice(0, 40)))
    if (!p) return null
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
    const first = walker.nextNode()
    return `${getComputedStyle(first.parentElement).fontFamily} | ${p.textContent.length}/${text.length} chars`
  }, typed)
  check(/^"?Kruti Dev"?,/.test(typedFamily ?? ""), "the typed paragraph renders in Kruti Dev", typedFamily ?? "paragraph not found")
  const latinNow = await run(true)
  await select(latinNow[1])
  await page.keyboard.type("on ")
  await page.select(".font-select", "kruti")
  await page.keyboard.type("dk;Z ")
  await sleep(600)
  const runs = await page.evaluate(() => {
    const out = {}
    window.__pager.view.state.doc.descendants((n) => {
      if (n.isText) for (const t of ["on ", "dk;Z "]) if (n.text.includes(t) && !(t in out)) out[t] = n.marks.some((m) => m.type.name === "fontFamily")
    })
    return out
  })
  check(runs["on "] === true, "typing on from an English run stays Georgia", JSON.stringify(runs))
  check(runs["dk;Z "] === false, "after choosing Kruti Dev in the dropdown, typing is Kruti Dev", JSON.stringify(runs))
  check((await fontSelect()) === "kruti", "the dropdown reads Kruti Dev while typing it", await fontSelect())
  await report("after typing in Kruti Dev")

  console.log("— English mixed with Kruti Dev")
  await open("?lang=mixed")
  check(/^Georgia,/.test(await editorFont()), "the document's font is Georgia", await editorFont())
  const krutiInMixed = await page.evaluate(() => {
    let n = 0
    window.__pager.view.state.doc.descendants((t) => {
      if (t.isText && t.marks.some((m) => m.type.name === "fontFamily" && /Kruti Dev/.test(m.attrs.family))) n++
    })
    return n
  })
  check(krutiInMixed > 20, "Hindi runs carry the Kruti Dev mark", `${krutiInMixed} runs`)
  await report("mixed English + Kruti Dev")
  await select(await endOfParagraph(5))
  await page.keyboard.press("Enter")
  await page.select(".font-select", "kruti")
  await page.keyboard.type(typed.slice(0, 200))
  await page.select(".font-select", "georgia")
  await page.keyboard.type(" and back to English")
  await sleep(600)
  const mixedTyping = await page.evaluate(() => {
    const out = {}
    window.__pager.view.state.doc.descendants((n) => {
      if (n.isText && n.text.includes(" and back to English")) out.english = n.marks.map((m) => m.type.name)
      if (n.isText && n.text.length >= 150 && n.marks.some((m) => /Kruti Dev/.test(m.attrs.family ?? ""))) out.kruti = (out.kruti ?? 0) + 1
    })
    return out
  })
  check(mixedTyping.kruti >= 1 && !(mixedTyping.english ?? ["?"]).includes("fontFamily"), "switching fonts while typing in an English document", JSON.stringify(mixedTyping))
  await report("mixed, after typing")

  console.log("— Malayalam in Gayathri")
  await open("?lang=ml")
  check(/^"?Gayathri"?,/.test(await editorFont()), "the document's font is Gayathri", await editorFont())
  check(await page.evaluate(() => document.fonts.check("16px Gayathri", "മ")), "Gayathri has loaded")
  await report("Malayalam in Gayathri")

  console.log("— Page margins")
  const MARGINS = [
    ["narrow", { top: 0.5, right: 0.5, bottom: 0.5, left: 0.5 }],
    ["moderate", { top: 1, right: 0.75, bottom: 1, left: 0.75 }],
    ["wide", { top: 1, right: 2, bottom: 1, left: 2 }],
    ["edit", { top: 0.6, right: 0.5, bottom: 1.4, left: 1.25 }],
  ]
  for (const lang of ["", "?lang=hi", "?lang=mixed", "?lang=ml", "?lang=table", "?lang=list", "?lang=nested", "?lang=format"]) {
    await open(lang)
    for (const [preset, m] of MARGINS) {
      await page.select(".margins-select", preset)
      if (preset === "edit") {
        for (const side of ["top", "right", "bottom", "left"]) {
          await page.$eval(`.margins-pop input[name=${side}]`, (el, v) => (el.value = String(v)), m[side])
        }
        await page.$eval(".margins-pop button[type=submit]", (el) => el.click())
      }
      await sleep(400)
      const errs = await page.evaluate((m) => {
        const { view: v, layout, geometry: g } = window.__pager
        const stack = v.dom.parentElement
        const out = []
        if (["top", "right", "bottom", "left"].some((side) => Math.abs(g[side] - m[side] * 96) > 0.01)) out.push(`geometry ${JSON.stringify(g)}`)
        const { contentH } = g
        const cs = getComputedStyle(v.dom)
        const col = v.dom.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
        if (Math.abs(col - g.contentW) > 0.01) out.push(`column ${col}`)
        const starts = layout.pages.map((p) => p.start)
        const painted = stack.style.backgroundPosition.split(",").map((p) => parseFloat(p.trim().split(" ")[1]))
        if (painted.join() !== starts.join()) out.push(`sheets painted at ${painted.join()}`)
        const origin = v.dom.getBoundingClientRect().top
        const gaps = [...v.dom.querySelectorAll(".page-gap")].sort((a, b) => a.dataset.page - b.dataset.page)
        if (gaps.length !== layout.breaks.length) out.push(`${gaps.length} gaps for ${layout.breaks.length} breaks`)
        gaps.forEach((gap, k) => {
          const r = gap.getBoundingClientRect()
          if (Math.abs(r.height - (g.band + layout.breaks[k].remaining)) > 0.5) out.push(`gap ${k} is ${r.height}px`)
          if (Math.abs(r.bottom - origin - starts[k + 1]) > 0.5) out.push(`page ${k + 2} lands at ${r.bottom - origin}, not ${starts[k + 1]}`)
        })
        const range = document.createRange()
        const walker = document.createTreeWalker(v.dom, NodeFilter.SHOW_TEXT, {
          acceptNode: (n) => (n.parentElement.closest(".page-gap") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
        })
        let outside = 0
        while (walker.nextNode()) {
          range.selectNodeContents(walker.currentNode)
          // A line height under the font's own box (1.15 in Georgia) leaves the glyph rect taller than its line: that excess is not on the page's account.
          const over = (r) => Math.max(0, r.height - parseFloat(getComputedStyle(walker.currentNode.parentElement).lineHeight))
          for (const r of range.getClientRects()) {
            if (r.height === 0) continue
            const k = starts.findLastIndex((s) => s <= r.top + over(r) - origin + 0.5)
            if (k < 0 || r.bottom - over(r) - origin > starts[k] + contentH + 0.5) outside++
          }
        }
        if (outside) out.push(`${outside} text rects outside a page`)
        return out
      }, m)
      check(errs.length === 0, `${lang || "English"} margins ${preset === "edit" ? "custom" : preset}`, errs.slice(0, 4).join("; "))
      await checkPrint(`${lang || "English"} margins ${preset === "edit" ? "custom" : preset}`)
    }
    await page.focus(".ProseMirror")
    for (let i = 0; i < MARGINS.length; i++) {
      await page.keyboard.down("Meta")
      await page.keyboard.press("z")
      await page.keyboard.up("Meta")
    }
    await sleep(400)
    const back = await page.evaluate(() => ({
      margins: window.__pager.view.state.doc.attrs.margins,
      select: document.querySelector(".margins-select").value,
      padding: getComputedStyle(window.__pager.view.dom).paddingLeft,
    }))
    check(back.margins.top === 1 && back.margins.left === 1 && back.select === "normal" && back.padding === "96px", `${lang || "English"} undo restores 1in margins`, JSON.stringify(back))
  }

  const tableLayout = async (label) => {
    const r = await page.evaluate(() => {
      const { view, layout, geometry } = window.__pager
      const { rows } = window.__pager.compareWithDom()
      const origin = view.dom.getBoundingClientRect().top
      const starts = layout.pages.map((p) => p.start)
      const out = []
      let worst = 0
      for (const row of rows) worst = Math.max(worst, Math.abs(row.dom - row.pretext))
      for (const tr of view.dom.querySelectorAll("tr:not(.page-gap)")) {
        const b = tr.getBoundingClientRect()
        const k = starts.findLastIndex((s) => s <= b.top - origin + 0.5)
        if (k < 0 || b.bottom - origin > starts[k] + geometry.contentH + 0.5) out.push(`row "${tr.textContent.slice(0, 20)}" crosses a page edge`)
        if (tr.querySelector(".page-gap")) out.push(`a gap inside row "${tr.textContent.slice(0, 20)}"`)
      }
      let between = 0
      layout.breaks.forEach((br, i) => {
        const parent = view.state.doc.resolve(br.pos).parent
        const gap = view.dom.querySelector(`.page-gap[data-page="${i}"]`)
        if (!gap) return void out.push(`gap ${i} missing`)
        if (Math.abs(gap.getBoundingClientRect().bottom - origin - starts[i + 1]) > 0.5) out.push(`gap ${i} lands ${gap.getBoundingClientRect().bottom - origin}, page starts ${starts[i + 1]}`)
        if (parent.type.name !== "table") return
        between++
        if (gap.tagName !== "TR" || gap.parentElement.tagName !== "TBODY") out.push(`gap ${i} is a ${gap.tagName} in a ${gap.parentElement.tagName}`)
        if (gap.nextElementSibling !== view.nodeDOM(br.pos)) out.push(`gap ${i} is not right before its row`)
      })
      return { rows: rows.length, worst, between, out }
    })
    check(r.rows > 0 && r.worst < 0.5, `${label}: ${r.rows} rows, Pretext row heights match the DOM`, `worst ${r.worst.toFixed(2)}px`)
    check(r.between > 0, `${label}: ${r.between} page break(s) between table rows`)
    check(r.out.length === 0, `${label}: rows whole on their page, gaps land the next row on its page`, r.out.slice(0, 4).join("; "))
    await checkPrint(label)
  }

  console.log("— Tables")
  await open("?lang=table")
  await report("tables")
  await tableLayout("table document")

  // Grow the last row on a page until it no longer fits: it moves whole.
  const lastRowBefore = await page.evaluate(() => {
    const { view, layout } = window.__pager
    const k = layout.breaks.findIndex((b) => view.state.doc.resolve(b.pos).parent.type.name === "table")
    const tr = view.dom.querySelector(`.page-gap[data-page="${k}"]`).previousElementSibling
    const cell = tr.lastElementChild.querySelector("p")
    const pos = view.posAtDOM(cell, cell.childNodes.length)
    view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(view.state.doc, pos)))
    view.focus()
    return { k, pos: view.posAtDOM(tr, 0) - 1, breaks: layout.breaks.map((b) => b.pos) }
  })
  await page.keyboard.type(" and more words typed into a cell, enough to make its row taller than the room left on the page.".repeat(2))
  await sleep(600)
  const moved = await page.evaluate((k) => window.__pager.layout.breaks[k].pos, lastRowBefore.k)
  check(moved !== lastRowBefore.breaks[lastRowBefore.k], "typing into the last row on a page moves the break above that row", `${lastRowBefore.breaks[lastRowBefore.k]} → ${moved}`)
  await tableLayout("after typing into a cell")

  await page.select(".margins-select", "narrow")
  await sleep(400)
  await tableLayout("narrow margins")
  await page.select(".margins-select", "wide")
  await sleep(400)
  await tableLayout("wide margins")

  console.log("— print preview of the table document")
  await open("?lang=table")
  await page.$eval(".print-preview", (el) => el.click())
  await page.waitForSelector("#print-modal:not(.pm-loading)")
  const printed = await page.evaluate(async () => {
    const { view, layout } = window.__pager
    const frame = document.querySelector(".pm-frame").contentDocument
    await frame.fonts.ready
    const sheets = [...frame.querySelectorAll(".sheet")]
    const bounds = [0, ...layout.breaks.map((b) => b.pos), view.state.doc.content.size]
    const mismatch = []
    const outside = []
    const rowsDiffer = []
    const live = [...view.dom.querySelectorAll("tr:not(.page-gap)")].map((tr) => tr.getBoundingClientRect().height)
    const print = [...frame.querySelectorAll("tr")].map((tr) => tr.getBoundingClientRect().height)
    live.forEach((h, i) => Math.abs(h - print[i]) > 0.5 && rowsDiffer.push(i))
    sheets.forEach((sheet, k) => {
      const text = [...sheet.children].filter((el) => !el.classList.contains("page-num")).map((el) => el.textContent).join("")
      if (text !== view.state.doc.textBetween(bounds[k], bounds[k + 1], "", "")) mismatch.push(k + 1)
      const cs = getComputedStyle(sheet)
      const r = sheet.getBoundingClientRect()
      const bottom = r.bottom - parseFloat(cs.paddingBottom)
      for (const tr of sheet.querySelectorAll("tr")) if (tr.getBoundingClientRect().bottom > bottom + 0.5) outside.push(`sheet ${k + 1}: ${tr.textContent.slice(0, 20)}`)
    })
    return { sheets: sheets.length, pages: layout.pages.length, tables: frame.querySelectorAll("table").length, mismatch, outside, rowsDiffer, rows: print.length }
  })
  await page.keyboard.press("Escape")
  check(printed.sheets === printed.pages, "one printed sheet per layout page", `${printed.sheets} sheets, ${printed.pages} pages`)
  check(printed.mismatch.length === 0, "every sheet holds the text between the editor's breaks", `mismatch on sheets ${printed.mismatch.join(", ")}`)
  check(printed.outside.length === 0, "every printed row sits inside its sheet's writable area", printed.outside.slice(0, 3).join("; "))
  check(printed.rowsDiffer.length === 0, `${printed.rows} printed rows as tall as on screen, in ${printed.tables} printed table pieces`, `rows ${printed.rowsDiffer.slice(0, 5).join(", ")}`)

  console.log("— a table in the Kruti Dev document, from the toolbar")
  await open("?lang=hi")
  const krutiText = await page.evaluate(() => {
    let s = ""
    window.__pager.view.state.doc.descendants((n) => {
      if (n.isText && !n.marks.length && s.length < 300) s += n.text
    })
    return s
  })
  await select(await endOfParagraph(6))
  await page.click(".insert-table")
  for (let i = 0; i < 9; i++) {
    await page.keyboard.type(krutiText.slice(i * 25, i * 25 + 12 + ((i * 37) % 80)))
    await page.keyboard.press("Tab")
  }
  await sleep(600)
  const inserted = await page.evaluate(() => {
    let rows = 0, header = 0
    window.__pager.view.state.doc.descendants((n) => {
      if (n.type.name === "tableRow") rows++
      if (n.type.name === "tableHeader") header++
    })
    return { rows, header }
  })
  check(inserted.rows === 3 && inserted.header === 3, "the toolbar inserts a 3 × 3 table with a header row", JSON.stringify(inserted))
  await report("Kruti Dev table")
  // Push the table down to a page edge with empty paragraphs above it.
  await select(await endOfParagraph(5))
  for (let i = 0; i < 40; i++) {
    const brk = await page.evaluate(() => window.__pager.layout.breaks.some((b) => window.__pager.view.state.doc.resolve(b.pos).parent.type.name === "table"))
    if (brk) break
    await page.keyboard.press("Enter")
    await sleep(30)
  }
  await sleep(400)
  await tableLayout("Kruti Dev table at a page edge")

  const listLayout = async (label) => {
    const r = await page.evaluate(() => {
      const { view, layout, geometry } = window.__pager
      const origin = view.dom.getBoundingClientRect().top
      const starts = layout.pages.map((p) => p.start)
      const out = []
      const levels = {}
      for (const p of view.dom.querySelectorAll("li p")) {
        let n = 0
        for (let el = p; el !== view.dom; el = el.parentElement) if (el.tagName === "UL" || el.tagName === "OL") n++
        levels[n] = (levels[n] ?? 0) + 1
      }
      layout.breaks.forEach((b, i) => {
        const gap = view.dom.querySelector(`.page-gap[data-page="${i}"]`)
        if (!gap) return void out.push(`gap ${i} missing`)
        const d = gap.getBoundingClientRect().bottom - origin - starts[i + 1]
        if (Math.abs(d) > 0.5) out.push(`gap ${i} off by ${d.toFixed(2)}`)
      })
      const range = document.createRange()
      const walker = document.createTreeWalker(view.dom, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (n.parentElement.closest(".page-gap") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      })
      while (walker.nextNode()) {
        range.selectNodeContents(walker.currentNode)
        for (const rr of range.getClientRects()) {
          if (rr.height === 0) continue
          const k = starts.findLastIndex((s) => s <= rr.top - origin + 0.5)
          if (k < 0 || rr.bottom - origin > starts[k] + geometry.contentH + 0.5) out.push(`text outside a page: ${walker.currentNode.data.slice(0, 20)}`)
        }
      }
      // Breaks inside a paragraph, by how many lists enclose it.
      const splits = {}
      for (const b of layout.breaks) {
        const $p = view.state.doc.resolve(b.pos)
        if ($p.parent.type.name !== "paragraph") continue
        let n = 0
        for (let d = 1; d <= $p.depth; d++) if (/List$/.test($p.node(d).type.name)) n++
        splits[n] = (splits[n] ?? 0) + 1
      }
      return { levels, splits, breaks: layout.breaks.map((b) => b.pos), out }
    })
    check(r.out.length === 0, `${label}: gaps land on the next page, no line leaves its page`, r.out.slice(0, 4).join("; "))
    await checkPrint(label)
    return r
  }
  const rerun = async () => {
    const before = await page.evaluate(() => window.__pager.layout.breaks.map((b) => b.pos))
    await page.evaluate(() => document.querySelector(".panel-buttons button").click())
    await sleep(500)
    const after = await page.evaluate(() => window.__pager.layout.breaks.map((b) => b.pos))
    return { before, after, same: JSON.stringify(before) === JSON.stringify(after) }
  }

  console.log("— Nested lists")
  await open("?lang=list")
  await report("nested lists")
  const listed = await listLayout("nested lists")
  check(Object.keys(listed.levels).length >= 4, "list paragraphs at every level, 1 to 4", JSON.stringify(listed.levels))
  check(Object.keys(listed.splits).some((n) => n >= 3), "a paragraph three or more levels deep splits across a page edge", `inline breaks by level ${JSON.stringify(listed.splits)}`)
  for (const preset of ["narrow", "moderate", "wide"]) {
    await page.select(".margins-select", preset)
    await sleep(400)
    await report(`nested lists, ${preset} margins`)
    await listLayout(`nested lists, ${preset} margins`)
  }
  await page.select(".margins-select", "normal")
  await sleep(400)

  console.log("— Formatting: line height, spacing, marks, citations, template variables, aligned tables")
  await open("?lang=format")
  const formatted = await page.evaluate(() => {
    const { view } = window.__pager
    const out = { lineHeights: new Set(), spaced: 0, citations: 0, variables: 0, marks: new Set(), aligns: new Set(), declined: 0 }
    view.state.doc.descendants((node) => {
      if (node.attrs.lineHeight != null) out.lineHeights.add(node.attrs.lineHeight)
      if (node.attrs.spaceBefore != null || node.attrs.spaceAfter != null) out.spaced++
      if (node.type.name === "citation") out.citations++
      if (node.type.name === "templateVariable") out.variables++
      if (node.type.name === "table") out.aligns.add(node.attrs.align)
      for (const mark of node.marks) out.marks.add(mark.type.name)
    })
    const pretext = window.__pager.compareWithDom().compared
    let units = 0
    view.state.doc.descendants((node) => {
      if (node.isTextblock || node.type.name === "tableRow") units++
      return node.type.name !== "tableRow"
    })
    return { ...out, lineHeights: [...out.lineHeights], marks: [...out.marks], aligns: [...out.aligns], pretext, units }
  })
  check(formatted.lineHeights.length >= 3 && formatted.spaced >= 4, "the seed sets line heights and block spacing", JSON.stringify(formatted.lineHeights))
  check(formatted.citations >= 4 && formatted.variables >= 4, "the seed holds citations and template variables", `${formatted.citations} / ${formatted.variables}`)
  check(["underline", "highlight", "textColor"].every((m) => formatted.marks.includes(m)), "the seed uses underline, highlight and colour")
  check(formatted.aligns.length === 3, "tables are aligned left, centre and right", formatted.aligns.join())
  check(formatted.pretext === formatted.units, "Pretext answers every block, none falls back to the DOM", `${formatted.pretext} of ${formatted.units}`)
  const itemFonts = await page.evaluate(() => {
    const { view } = window.__pager
    const out = { items: 0, sized: 0, inFamily: 0, unstyled: 0 }
    view.state.doc.descendants((node, pos) => {
      if (node.type.name !== "listItem" || (node.attrs.fontSize == null && node.attrs.fontFamily == null)) return
      out.items++
      const li = view.nodeDOM(pos)
      if (!li.style.fontSize && !li.style.fontFamily) out.unstyled++
      const size = parseFloat(getComputedStyle(li).fontSize)
      for (const el of li.querySelectorAll("p")) if (el.closest("li") === li && parseFloat(getComputedStyle(el).fontSize) === size && size !== 16) out.sized++
      for (const el of li.querySelectorAll(":scope > p, :scope > h3")) if (getComputedStyle(el).fontFamily === getComputedStyle(li).fontFamily && node.attrs.fontFamily) out.inFamily++
    })
    return out
  })
  check(itemFonts.items >= 5 && itemFonts.unstyled === 0, "list items carry their own font size and family as inline style", JSON.stringify(itemFonts))
  check(itemFonts.sized >= 5 && itemFonts.inFamily >= 4, "their paragraphs inherit the size, and their paragraphs and headings the family", JSON.stringify(itemFonts))
  await report("formatting seed")
  // A citation is a plain inline span, as the app renders it: it wraps with the text, and adds nothing to its lines.
  const citationLayout = () =>
    page.evaluate(() => {
      const { view, layout, geometry } = window.__pager
      const origin = view.dom.getBoundingClientRect().top
      const starts = layout.pages.map((p) => p.start)
      const out = { total: 0, boxed: 0, wrapped: 0, midLine: 0, inCell: 0, inItem: 0, boldLarge: 0, cut: 0, outside: 0, plain: 0, taller: 0 }
      for (const el of view.dom.querySelectorAll(".citation")) {
        const cs = getComputedStyle(el)
        const block = el.closest("p, h1, h2, h3")
        out.total++
        if (cs.display !== "inline" || parseFloat(cs.paddingLeft) + parseFloat(cs.paddingTop) + parseFloat(cs.marginLeft) !== 0) out.boxed++
        const rects = [...el.getClientRects()].filter((r) => r.height > 0)
        if (rects.length > 1) out.wrapped++
        if (rects[0].left - block.getBoundingClientRect().left > 20) out.midLine++
        if (el.closest("td, th")) out.inCell++
        if (el.closest("li")) out.inItem++
        if (parseFloat(cs.fontSize) > parseFloat(getComputedStyle(block).fontSize) && parseInt(cs.fontWeight) >= 700) out.boldLarge++
        const pages = new Set(rects.map((r) => starts.findLastIndex((s) => s <= r.top - origin + 0.5)))
        if (pages.size > 1) out.cut++
        const k = [...pages][0]
        if (rects.some((r) => r.bottom - origin > starts[k] + geometry.contentH + 0.5)) out.outside++
        // The font shorthand computes to "" in Chrome, so compare its parts.
        const sameFont = (x, y) => ["fontSize", "fontFamily", "fontWeight", "fontStyle"].every((k) => x[k] === y[k])
        // A paragraph of only plain text and citations in the block's own font: every line is the block's line height.
        if ([...block.querySelectorAll(":not([class^=ProseMirror-])")].every((c) => c.classList.contains("citation") && sameFont(getComputedStyle(c), getComputedStyle(block)))) {
          out.plain++
          const range = document.createRange()
          range.selectNodeContents(block)
          const tops = new Set([...range.getClientRects()].filter((r) => r.height > 0).map((r) => Math.round(r.top)))
          const gaps = [...block.querySelectorAll(".page-gap")].reduce((sum, g) => sum + g.getBoundingClientRect().height, 0)
          if (Math.abs(block.getBoundingClientRect().height - gaps - tops.size * parseFloat(getComputedStyle(block).lineHeight)) > 0.5) out.taller++
        }
      }
      return out
    })
  const cites = await citationLayout()
  check(cites.total >= 30 && cites.boxed === 0, "every citation is a plain inline span: no padding, margin or box of its own", JSON.stringify(cites))
  check(cites.midLine >= 4 && cites.wrapped >= 6, "citations sit mid-line, and wrap onto the next lines with the text")
  check(cites.inCell >= 3 && cites.inItem >= 4 && cites.boldLarge >= 3, "citations in table cells and list items, and in bold at a larger size")
  check(cites.cut === 0 && cites.outside === 0, "no citation is cut by a page edge")
  check(cites.plain >= 3 && cites.taller === 0, "a line with a citation is as tall as a line without one")
  const tableBoxes = await page.evaluate(() =>
    [...document.querySelectorAll("#paper .ProseMirror > .tableWrapper")].map((w) => {
      const [outer, inner] = [w.getBoundingClientRect(), w.querySelector("table").getBoundingClientRect()]
      return { align: w.dataset.align, left: Math.round(inner.left - outer.left), right: Math.round(outer.right - inner.right) }
    })
  )
  check(
    tableBoxes.length === 3 && tableBoxes[0].left === 0 && Math.abs(tableBoxes[1].left - tableBoxes[1].right) <= 1 && tableBoxes[2].right === 0 && tableBoxes[2].left > 0,
    "an aligned table sits left, centred or right in its column",
    JSON.stringify(tableBoxes)
  )
  for (const preset of ["narrow", "moderate", "wide"]) {
    await page.select(".margins-select", preset)
    await sleep(400)
    await report(`formatting, ${preset} margins`)
  }
  await page.select(".margins-select", "normal")
  await sleep(400)
  const fullRerun = async (label) => {
    const live = await page.evaluate(() => JSON.stringify(window.__pager.layout.breaks))
    await page.evaluate(() => window.__pager.view.dispatch(window.__pager.view.state.tr.setMeta(window.__pager.key, { type: "full" })))
    await sleep(300)
    const again = await page.evaluate(() => JSON.stringify(window.__pager.layout.breaks))
    check(live === again, `${label}: the live layout equals a full re-run`)
  }
  for (const [title, value] of [["Line height", "2"], ["Space before the block", "24"], ["Space after the block", "0"], ["Line height", "1"]]) {
    await page.focus(".ProseMirror")
    await page.keyboard.down("Meta")
    await page.keyboard.press("a")
    await page.keyboard.up("Meta")
    await page.select(`select[title="${title}"]`, value)
    await sleep(500)
    await report(`whole document, ${title.toLowerCase()} ${value}`)
    await fullRerun(`${title.toLowerCase()} ${value}`)
  }
  // Two blocks in a cell, every block with space before and after: margins collapse between them and stay inside the cell.
  await page.evaluate(() => {
    const { view } = window.__pager
    const { paragraph } = view.state.schema.nodes
    let at = -1
    view.state.doc.descendants((node, pos) => {
      if (at < 0 && node.type.name === "tableCell") at = pos + 1
    })
    view.dispatch(view.state.tr.insert(at, paragraph.create(null, view.state.schema.text("A second block in the cell"))))
  })
  await page.focus(".ProseMirror")
  await page.keyboard.down("Meta")
  await page.keyboard.press("a")
  await page.keyboard.up("Meta")
  // Back to the styles' line heights: at line height 1 a list marker is taller than its item's first line and pushes it down, which no measurer models.
  await page.select('select[title="Line height"]', "")
  await page.select('select[title="Space after the block"]', "12")
  await sleep(500)
  await report("whole document, space before 24 and after 12, two blocks in a cell")
  await fullRerun("space before 24 and after 12")
  const landing = await page.evaluate(() => {
    const { view, layout } = window.__pager
    const origin = view.dom.getBoundingClientRect().top
    const gaps = [...view.dom.querySelectorAll(".page-gap")].sort((a, b) => a.dataset.page - b.dataset.page)
    return { gaps: gaps.length, off: gaps.filter((g, i) => Math.abs(g.getBoundingClientRect().bottom - origin - layout.pages[i + 1].start) > 0.5).length }
  })
  check(landing.gaps === (await page.evaluate(() => window.__pager.layout.breaks.length)) && landing.off === 0, "collapsed margins: every gap lands on its page start", JSON.stringify(landing))
  await page.evaluate(() => {
    const { view } = window.__pager
    let at = -1
    view.state.doc.descendants((node, pos) => {
      if (at < 0 && node.type.name === "paragraph" && node.textContent.length > 300) at = pos + 150
    })
    const Sel = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Sel.near(view.state.doc.resolve(at))))
  })
  await page.click(".insert-citation")
  await page.click(".insert-variable")
  await sleep(400)
  await report("a citation and a template variable inserted from the toolbar")
  await fullRerun("inserted atoms")
  // A citation three lines long, starting on the last line of a page: the whole of it moves to the next page.
  const edge = await page.evaluate(() => {
    const { view, layout } = window.__pager
    const { doc, schema } = view.state
    for (const b of layout.breaks) {
      const $p = doc.resolve(b.pos)
      const at = b.pos - 30
      const $at = doc.resolve(Math.max(at, 0))
      if ($p.parent.type.name !== "paragraph" || $at.parent !== $p.parent || $at.textOffset === 0) continue
      const text = "In re: The Consolidated Appeals of the Example Municipal Corporation, the Example Development Authority and Others v. The Residents' Welfare Association of Example Nagar and Others, Civil Appeal Nos. 1234-1240 of 2019, (2021) 7 SCC 456"
      view.dispatch(view.state.tr.insert(at, schema.nodes.citation.create({ text })))
      return { at, start: $p.start() }
    }
    return null
  })
  check(edge != null, "a paragraph split across a page edge exists to put a citation in")
  if (edge) {
    await sleep(500)
    const placed = await page.evaluate(({ at, start }) => {
      const { view, layout } = window.__pager
      const para = view.state.doc.resolve(at).parent
      const el = view.nodeDOM(at)
      const lines = [...el.getClientRects()].filter((r) => r.height > 0).length
      return { lines, breaks: layout.breaks.map((b) => b.pos).filter((pos) => pos > start && pos < start + para.content.size) }
    }, edge)
    check(placed.lines >= 3 && placed.breaks.length === 1 && placed.breaks[0] < edge.at, "a long citation at a page edge: the break falls on a line start before it", JSON.stringify({ ...placed, at: edge.at }))
    const after = await citationLayout()
    check(after.cut === 0 && after.outside === 0, "a long citation at a page edge: all of it is on the next page", JSON.stringify(after))
    await report("a long citation at a page edge")
    await fullRerun("long citation at a page edge")
  }
  // An item's font set on a list that has none: every paragraph in it, nested items included, is measured again.
  const refonted = await page.evaluate(() => {
    const { view } = window.__pager
    let at = -1
    view.state.doc.descendants((node, pos) => {
      if (at < 0 && node.type.name === "listItem" && node.attrs.fontSize == null && node.attrs.fontFamily == null && node.childCount > 1 && node.textContent.length > 400) at = pos
    })
    if (at < 0) return null
    const before = JSON.stringify(window.__pager.layout.breaks)
    view.dispatch(view.state.tr.setNodeMarkup(at, undefined, { fontSize: 21, fontFamily: '"Courier New", Courier, monospace' }))
    return { at, before }
  })
  check(refonted != null, "a list item without a font of its own exists to set one on")
  if (refonted) {
    await sleep(500)
    const after = await page.evaluate(() => JSON.stringify(window.__pager.layout.breaks))
    check(after !== refonted.before, "setting an item's font moves the breaks")
    await report("an item's font size and family set on an existing item")
    await fullRerun("item font set")
    await page.evaluate((at) => window.__pager.view.dispatch(window.__pager.view.state.tr.setNodeMarkup(at, undefined, { fontSize: null, fontFamily: null })), refonted.at)
    await sleep(500)
    const restored = await page.evaluate(() => JSON.stringify(window.__pager.layout.breaks))
    check(restored === refonted.before, "clearing it restores the breaks")
    await report("the item's font cleared")
  }

  console.log("— Merged cells: rows joined by a merged cell move as one group")
  await open("?lang=merged")
  const mergedState = () =>
    page.evaluate(() => {
      const { view, layout } = window.__pager
      const origin = view.dom.getBoundingClientRect().top
      const gaps = [...view.dom.querySelectorAll(".page-gap")].sort((a, b) => a.dataset.page - b.dataset.page)
      const tops = gaps.map((g) => g.getBoundingClientRect().top)
      const cells = [...view.dom.querySelectorAll("td[rowspan], th[rowspan]")].filter((c) => c.rowSpan > 1)
      const crossed = cells.filter((c) => {
        const r = c.getBoundingClientRect()
        return tops.some((t) => t > r.top + 0.5 && t < r.bottom - 0.5)
      }).length
      const landing = gaps.filter((g, i) => Math.abs(g.getBoundingClientRect().bottom - origin - layout.pages[i + 1].start) > 0.5).length
      let units = 0
      view.state.doc.descendants((node) => {
        if (node.isTextblock) units++
        return node.type.name !== "table"
      })
      const result = window.__pager.compareWithDom()
      // The groups Pretext declined, counted under the heading above their table.
      const declined = {}
      for (const pos of result.declined) {
        let title = ""
        view.state.doc.forEach((node, offset) => {
          if (offset < pos && node.type.name === "heading") title = node.textContent
        })
        const key = view.state.doc.resolve(pos).parent.type.name === "table" ? title : "outside a table"
        declined[key] = (declined[key] ?? 0) + 1
      }
      return { declined, spans: cells.length, rowGaps: gaps.filter((g) => g.tagName === "TR").length, crossed, landing, gaps: gaps.length, pretext: result.compared, rows: result.rows.length, units }
    })
  let merged = await mergedState()
  check(merged.spans >= 20, "the seed holds cells merged across rows", `${merged.spans}`)
  check(merged.pretext === merged.units + merged.rows, "Pretext answers every block outside the tables", `${merged.pretext} of ${merged.units + merged.rows}`)
  const declinedGroups = { "One merged cell inside another": 1, "Overlapping merged cells": 3 }
  check(JSON.stringify(merged.declined) === JSON.stringify(declinedGroups), `Pretext answers ${merged.rows} groups of rows and declines only the nested and the overlapping ones`, JSON.stringify(merged.declined))
  check(merged.rowGaps > 0, "pages break inside tables with merged cells", `${merged.rowGaps} of ${merged.gaps} gaps`)
  check(merged.crossed === 0, "no page break crosses a merged cell", `${merged.crossed}`)
  check(merged.landing === 0, "every gap lands on its page start", `${merged.landing}`)
  await report("merged-cells seed")
  for (const preset of ["narrow", "moderate", "wide", "normal"]) {
    await page.select(".margins-select", preset)
    await sleep(400)
    await report(`merged cells, ${preset} margins`)
    merged = await mergedState()
    check(merged.crossed === 0 && merged.landing === 0, `${preset} margins: no break crosses a merged cell, gaps land`, `${merged.crossed} / ${merged.landing}`)
  }
  await fullRerun("merged cells")
  // Merge the two rows on either side of a break: the break has to move off them.
  const before = merged.spans
  const joined = await page.evaluate(() => {
    const { view, layout } = window.__pager
    for (const b of layout.breaks) {
      const $p = view.state.doc.resolve(b.pos)
      if ($p.parent.type.name !== "table" || !$p.nodeBefore || !$p.nodeAfter) continue
      const upper = b.pos - 1 - $p.nodeBefore.lastChild.nodeSize
      const lower = b.pos + $p.nodeAfter.nodeSize - 1 - $p.nodeAfter.lastChild.nodeSize
      const plain = (pos) => view.state.doc.nodeAt(pos).attrs.rowspan === 1 && view.state.doc.nodeAt(pos).attrs.colspan === 1
      if (!plain(upper) || !plain(lower)) continue
      if (Math.abs(view.nodeDOM(upper).getBoundingClientRect().left - view.nodeDOM(lower).getBoundingClientRect().left) > 0.5) continue
      window.__mergeAt = { upper, lower }
      return true
    }
    return false
  })
  check(joined, "a break between two plain rows exists to merge across")
  if (joined) {
    await page.evaluate(() => {
      const { view } = window.__pager
      const { upper, lower } = window.__mergeAt
      const Selection = Object.getPrototypeOf(view.state.selection.constructor)
      view.dispatch(view.state.tr.setSelection(Selection.fromJSON(view.state.doc, { type: "cell", anchor: upper, head: lower })))
    })
    await page.click(".merge-cells")
    await sleep(500)
    merged = await mergedState()
    check(merged.spans === before + 1, "merging two cells from the toolbar adds a merged cell", `${before} → ${merged.spans}`)
    check(merged.crossed === 0 && merged.landing === 0, "after the merge no break crosses a merged cell, gaps land", `${merged.crossed} / ${merged.landing}`)
    await report("after merging across a break")
    await fullRerun("merged across a break")
    await page.click(".split-cell")
    await sleep(500)
    merged = await mergedState()
    check(merged.spans === before, "splitting the cell restores the rows", `${merged.spans}`)
    await report("after splitting the cell")
    await fullRerun("split again")
  }
  await open("?lang=list")

  const deepSplit = await page.evaluate(() => {
    const { view, layout } = window.__pager
    let best = null
    for (const b of layout.breaks) {
      const $p = view.state.doc.resolve(b.pos)
      if ($p.parent.type.name !== "paragraph") continue
      if (!best || $p.depth > best.depth) best = { depth: $p.depth, end: $p.end() }
    }
    return best
  })
  await select(deepSplit.end)
  await page.keyboard.type(" Typed into a nested item that straddles a page edge, long enough to carry another line or two onto the next page.")
  await sleep(600)
  await report("after typing into a nested item")
  await listLayout("after typing into a nested item")
  const typedRerun = await rerun()
  check(typedRerun.same, "after typing into a nested item, the breaks match a full re-run", JSON.stringify(typedRerun))

  const sinkable = await page.evaluate(() => {
    let at = null
    window.__pager.view.state.doc.descendants((n, pos, parent, index) => {
      if (at === null && n.type.name === "listItem" && index > 0 && n.firstChild.textContent.length > 200) at = pos + 2
    })
    return at
  })
  const original = await page.evaluate(() => window.__pager.layout.breaks.map((b) => b.pos))
  await select(sinkable)
  await page.keyboard.press("Tab")
  await sleep(500)
  const sunk = await page.evaluate((at) => {
    const $p = window.__pager.view.state.doc.resolve(at)
    let n = 0
    for (let d = 1; d <= $p.depth; d++) if (/List$/.test($p.node(d).type.name)) n++
    return n
  }, sinkable)
  check(sunk >= 2, "Tab sinks the item a level", `${sunk} lists around it`)
  await report("after Tab")
  await listLayout("after Tab")
  check((await rerun()).same, "after Tab, the breaks match a full re-run")
  await page.keyboard.down("Shift")
  await page.keyboard.press("Tab")
  await page.keyboard.up("Shift")
  await sleep(500)
  await report("after Shift-Tab")
  await listLayout("after Shift-Tab")
  const lifted = await page.evaluate(() => window.__pager.layout.breaks.map((b) => b.pos))
  check(JSON.stringify(lifted) === JSON.stringify(original), "Shift-Tab restores the original breaks", `${JSON.stringify(original)} → ${JSON.stringify(lifted)}`)

  console.log("— print preview of the nested lists")
  await open("?lang=list")
  await page.$eval(".print-preview", (el) => el.click())
  await page.waitForSelector("#print-modal:not(.pm-loading)")
  const printedList = await page.evaluate(async () => {
    const { view, layout } = window.__pager
    const frame = document.querySelector(".pm-frame").contentDocument
    await frame.fonts.ready
    const sheets = [...frame.querySelectorAll(".sheet")]
    const bounds = [0, ...layout.breaks.map((b) => b.pos), view.state.doc.content.size]
    const depth = (el, root) => {
      let n = 0
      for (; el && el !== root; el = el.parentElement) if (el.tagName === "UL" || el.tagName === "OL") n++
      return n
    }
    // In print, the continuation of an item cut in two carries no number.
    const number = (li) => li.parentElement.start + [...li.parentElement.children].filter((c) => c.tagName === "LI").indexOf(li)
    const screenNumbers = [...view.dom.querySelectorAll("ol > li")].map(number)
    const printNumbers = [...frame.querySelectorAll(".sheet ol > li:not(.li-continued)")].map(number)
    const wrongNumber = screenNumbers.flatMap((n, i) => (printNumbers[i] === n ? [] : [`item ${i}: printed ${printNumbers[i]}, on screen ${n}`]))
    // A paragraph split across pages prints once per page.
    const screenDepths = [...view.dom.querySelectorAll("p")].flatMap((p) => Array(1 + p.querySelectorAll(".page-gap").length).fill(depth(p, view.dom)))
    const printDepths = [...frame.querySelectorAll(".sheet p")].map((p) => depth(p, p.closest(".sheet")))
    const wrongDepth = screenDepths.flatMap((d, i) => (printDepths[i] === d ? [] : [`paragraph ${i}: printed ${printDepths[i]} deep, on screen ${d}`]))
    if (screenNumbers.length !== printNumbers.length) wrongNumber.push(`${printNumbers.length} printed numbers, ${screenNumbers.length} on screen`)
    if (screenDepths.length !== printDepths.length) wrongDepth.push(`${printDepths.length} printed paragraphs, ${screenDepths.length} on screen`)
    const continuedItems = frame.querySelectorAll(".li-continued").length
    const numbered = printNumbers.length
    const mismatch = [], outside = []
    sheets.forEach((sheet, k) => {
      const text = [...sheet.children].filter((el) => !el.classList.contains("page-num")).map((el) => el.textContent).join("")
      if (text !== view.state.doc.textBetween(bounds[k], bounds[k + 1], "", "")) mismatch.push(k + 1)
      const cs = getComputedStyle(sheet)
      const r = sheet.getBoundingClientRect()
      const top = r.top + parseFloat(cs.paddingTop), bottom = r.bottom - parseFloat(cs.paddingBottom)
      const walker = frame.createTreeWalker(sheet, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest(".page-num") ? 2 : 1) })
      const range = frame.createRange()
      while (walker.nextNode()) {
        range.selectNodeContents(walker.currentNode)
        for (const rr of range.getClientRects()) if (rr.height > 0 && (rr.top < top - 0.5 || rr.bottom > bottom + 0.5)) outside.push(`sheet ${k + 1}`)
      }
    })
    return { sheets: sheets.length, pages: layout.pages.length, mismatch, wrongNumber, wrongDepth, outside, numbered, continuedItems, depths: printDepths.length }
  })
  await page.keyboard.press("Escape")
  check(printedList.sheets === printedList.pages, "one printed sheet per layout page", `${printedList.sheets} sheets, ${printedList.pages} pages`)
  check(printedList.mismatch.length === 0, "every sheet holds the text between the editor's breaks", `mismatch on sheets ${printedList.mismatch.join(", ")}`)
  check(printedList.numbered > 0 && printedList.wrongNumber.length === 0, `${printedList.numbered} printed items carry their on-screen numbers, in order (${printedList.continuedItems} continued items unnumbered)`, printedList.wrongNumber.slice(0, 3).join("; "))
  check(printedList.wrongDepth.length === 0, `${printedList.depths} printed paragraphs each at its on-screen nesting level`, printedList.wrongDepth.slice(0, 3).join("; "))
  check(printedList.outside.length === 0, "every printed line sits inside its sheet's writable area", printedList.outside.slice(0, 3).join("; "))

  console.log("— the nested list in the Kruti Dev document")
  await open("?lang=hi")
  await report("Kruti Dev with a nested list")
  const krutiList = await listLayout("Kruti Dev with a nested list")
  check(Object.keys(krutiList.levels).length >= 3, "Kruti Dev list paragraphs at three levels", JSON.stringify(krutiList.levels))
  for (const preset of ["narrow", "wide"]) {
    await page.select(".margins-select", preset)
    await sleep(400)
    await report(`Kruti Dev nested list, ${preset} margins`)
    await listLayout(`Kruti Dev nested list, ${preset} margins`)
  }
} finally {
  await browser.close()
  try { process.kill(-server.pid) } catch {}
}
process.exit(failures === 0 ? 0 : 1)
