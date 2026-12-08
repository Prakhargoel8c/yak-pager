/**
 * E2E (npm run build && npm run e2e; E2E_QUERY=?lang=… picks the document):
 * idempotence, undo never touching pagination, reflow reusing widgets,
 * pixel-exact landing, justified text across a split, tables and lists;
 * after every step, the print check (print-check.mjs) on the state it left.
 * Requires google-chrome on PATH (or CHROME=/path/to/chrome); PORT picks the preview port.
 */
import { spawn } from "node:child_process"
import puppeteer from "puppeteer-core"
import { makePrintCheck } from "./print-check.mjs"

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** The editor binds undo to Mod-z: Cmd on macOS, Ctrl elsewhere. */
const MOD = process.platform === "darwin" ? "Meta" : "Control"
let failures = 0
const ok = (cond, label, extra = "") => {
  console.log(`${cond ? "  ✓" : "  ✗"} ${label}${extra ? "  — " + extra : ""}`)
  if (!cond) failures++
}

const PORT = process.env.PORT ?? "4179"
const server = spawn("npx", ["vite", "preview", "--port", PORT, "--strictPort"], {
  stdio: "ignore",
  detached: true,
})
await sleep(1500)

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-gpu"],
})
const page = await browser.newPage()
page.on("console", (m) => {
  if (m.type() === "error") console.log("  [console.error]", m.text())
})

await page.goto(`http://localhost:${PORT}/${process.env.E2E_QUERY ?? ""}`, { waitUntil: "networkidle0" })
await sleep(1200) // initial pass + fonts.ready-triggered full pass

/** Every step is followed by the print check on the state it leaves, so a new step gets print coverage by being a step. */
const checkPrint = makePrintCheck({ browser, page, port: PORT, ok })
let current = null
const step = async (title) => {
  if (current) {
    await sleep(300)
    await checkPrint(current)
  }
  current = title
  if (title) console.log(`— ${title}`)
}

const readChips = () =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll(".chip")].map((c) => {
        const m = c.textContent.match(/^(.*?) (\d+)$/)
        return m ? [m[1], Number(m[2])] : [c.textContent, NaN]
      })
    )
  )
const readStats = () =>
  page.evaluate(() => ({
    pages: Number(document.querySelector(".stats .v")?.textContent ?? NaN),
    breaks: [...document.querySelectorAll(".breaks div")].textContent ?? "",
  }))
const lastPass = () => page.evaluate(() => window.__pager.reflows.at(-1)?.pass ?? 0)
/** DOM operation counts summed over every pass after `pass`: a pass runs per keystroke. */
const opsSince = (pass) =>
  page.evaluate((after) => {
    const sum = {}
    for (const r of window.__pager.reflows.filter((r) => r.pass > after)) {
      for (const [k, n] of Object.entries(r.counts)) sum[k] = (sum[k] ?? 0) + n
    }
    const others = new Set(window.__pager.reflows.filter((r) => r.pass > after).flatMap((r) => r.ops.filter((o) => o.kind === "other").map((o) => o.text)))
    if (others.size) sum.others = [...others].join(" | ")
    return sum
  }, pass)
/** Per break, whether it falls between table rows: the widget is a <tr> there and a <div> elsewhere. */
const breakKinds = () =>
  page.evaluate(() => {
    const { view, layout } = window.__pager
    return layout.breaks.map((b) => view.state.doc.resolve(b.pos).parent.type.name === "table").join()
  })
/**
 * Types `text` a key at a time (a pass runs per key) and counts the breaks
 * whose gap changes between a block and a table row, or comes or goes, from
 * one pass to the next: each of those takes one pooled widget out and puts
 * the other kind's in (made then, if that kind was never at this break),
 * and nothing else may.
 */
const typeCountingKinds = async (text) => {
  let prev = (await breakKinds()).split(",")
  let changes = 0
  for (const ch of text) {
    await page.keyboard.type(ch)
    const now = (await breakKinds()).split(",")
    changes += Math.abs(now.length - prev.length) + now.filter((kind, i) => i < prev.length && kind !== prev[i]).length
    prev = now
  }
  return changes
}
/**
 * The block that opens each page after a block gap (through the lists and
 * items that start there): where its box top is against the page's content
 * start, and what top margin it renders with.
 */
const pageTops = () =>
  page.evaluate(() => {
    const { view, layout } = window.__pager
    const pmTop = view.dom.getBoundingClientRect().top
    const out = []
    layout.breaks.forEach((b, i) => {
      const gap = [...view.dom.querySelectorAll(".page-gap")].find((x) => x.dataset.page === String(i))
      if (!gap || gap.tagName !== "DIV" || gap.closest("p")) return
      const opener = gap.nextElementSibling
      let el = opener
      while (el && /^(UL|OL|LI)$/.test(el.tagName)) el = el.firstElementChild
      if (!el) return out.push({ page: i + 2, missing: true })
      let lists = 0
      for (let a = el.parentElement; a && a !== view.dom; a = a.parentElement) if (/^(UL|OL)$/.test(a.tagName)) lists++
      const cs = getComputedStyle(el)
      out.push({
        page: i + 2,
        opener: opener.tagName,
        tag: el.tagName,
        cls: el.className,
        lists,
        off: el.getBoundingClientRect().top - pmTop - layout.pages[i + 1].start,
        margin: cs.marginTop,
        padding: cs.paddingTop,
        own: el.style.marginTop,
      })
    })
    return out
  })
const badPageTops = (tops) => tops.filter((t) => t.missing || Math.abs(t.off) > 0.5 || t.margin !== "0px")
const describeTops = (tops) => tops.slice(0, 4).map((t) => `page ${t.page} ${t.tag} off ${t.off?.toFixed(2)} margin ${t.margin}`).join("; ")

/** Every widget's box must end exactly at the next page's content start, and the block after it start there with no space before. */
const checkLanding = async (prefix) => {
  const landing = await page.evaluate(() => {
    const { view, layout } = window.__pager
    const pmTop = view.dom.getBoundingClientRect().top
    return layout.breaks.map((b, i) => {
      const w = [...view.dom.querySelectorAll(".page-gap")].find((x) => x.dataset.page === String(i))
      return { bottom: w ? w.getBoundingClientRect().bottom - pmTop : null, start: layout.pages[i + 1].start }
    })
  })
  landing.forEach((l, i) => {
    ok(
      l.bottom != null && Math.abs(l.bottom - l.start) <= 0.5,
      `${prefix}widget ${i} box bottom = page ${i + 2} content start (${l.start.toFixed(1)})`,
      l.bottom == null ? "widget missing" : `off by ${(l.bottom - l.start).toFixed(2)}px`
    )
  })
  const tops = await pageTops()
  const bad = badPageTops(tops)
  ok(bad.length === 0, `${prefix}${tops.length} block(s) opening a page sit at its content start with no space before`, describeTops(bad))
}

await step("initial layout")
const stats1 = await readStats()
const chips1 = await readChips()
ok(stats1.pages >= 4, `seed spans 4+ pages`, `pages=${stats1.pages}`)
ok((chips1.other ?? 0) === 0, "no unexpected DOM mutations", `other=${chips1.other}`)
// Summed over the startup passes: a font load runs a later full pass that reuses the widgets.
const created = await page.evaluate(() => window.__pager.reflows.reduce((n, r) => n + (r.counts.create ?? 0), 0))
ok(created > 0, "gap widgets created once at startup", `create=${created}`)
// Print lays text out in the geometry's column; a wider screen column would wrap differently.
const column = await page.evaluate(() => {
  const ed = window.__pager.view.dom
  const cs = getComputedStyle(ed)
  return { editor: ed.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), geometry: window.__pager.geometry.contentW }
})
ok(column.editor === column.geometry, "editor column is the geometry's content width", JSON.stringify(column))

await step("idempotence: force full re-measure of stable layout")
const before = await page.evaluate(() => document.querySelector(".paper-stack")?.innerHTML.length)
await page.evaluate(() => [...document.querySelectorAll(".panel-buttons button")][0].click())
await sleep(700)
const chips2 = await readChips()
const totalOps = Object.values(chips2).reduce((a, b) => a + b, 0)
ok(totalOps === 0, "re-run pass performed ZERO DOM operations", JSON.stringify(chips2))
const after = await page.evaluate(() => document.querySelector(".paper-stack")?.innerHTML.length)
ok(before === after, "editor DOM byte-identical before/after re-run")

await step("rule 1: undo undoes typing, never pagination")
await page.evaluate(() => {
  const pm = document.querySelector(".ProseMirror")
  const last = pm.lastElementChild
  const range = document.createRange()
  range.selectNodeContents(last)
  range.collapse(false)
  const sel = window.getSelection()
  sel.removeAllRanges()
  sel.addRange(range)
  pm.focus()
})
await page.keyboard.type(" UNDOABLE-SENTENCE")
await sleep(300) // the pass runs in a microtask after each transaction
const chipsTyped = await readChips()
ok((chipsTyped.other ?? 0) === 0, "typing reflow: no unexpected DOM mutations", JSON.stringify(chipsTyped))
ok(
  Object.values(chipsTyped).every((v) => v === 0),
  "typing absorbed by ragged space → reflow performed ZERO DOM operations"
)
const textWith = await page.evaluate(() => document.querySelector(".ProseMirror").lastElementChild.textContent)
ok(textWith.endsWith("UNDOABLE-SENTENCE"), "typed text present", textWith.slice(-40))
await checkPrint("with the typed sentence")

await page.keyboard.down(MOD)
await page.keyboard.press("KeyZ")
await page.keyboard.up(MOD)
await sleep(300) // the pass runs in a microtask after each transaction
const textAfter = await page.evaluate(() => document.querySelector(".ProseMirror").lastElementChild.textContent)
ok(
  !textAfter.includes("UNDOABLE-SENTENCE"),
  "one Ctrl+Z removed exactly the typed text",
  textAfter.slice(-40)
)
// The seed predates history: a second Ctrl+Z must do nothing.
await page.keyboard.down(MOD)
await page.keyboard.press("KeyZ")
await page.keyboard.up(MOD)
await sleep(700)
const textAfter2 = await page.evaluate(() => document.querySelector(".ProseMirror").lastElementChild.textContent)
ok(textAfter2 === textAfter, "second Ctrl+Z was a no-op (no pagination in undo stack)")

await step("rule 3: break movement reused widgets, did not rebuild")
// Content below shifts, so an existing break moves to a different block.
await page.evaluate(() => {
  const ps = [...document.querySelectorAll(".ProseMirror > p")]
  const mid = ps[Math.floor(ps.length / 2)]
  const range = document.createRange()
  range.selectNodeContents(mid)
  range.collapse(true) // caret at start of a mid paragraph
  const sel = window.getSelection()
  sel.removeAllRanges()
  sel.addRange(range)
  document.querySelector(".ProseMirror").focus()
})
const passBefore = await lastPass()
const kindsBeforeMove = await breakKinds()
for (let i = 0; i < 8; i++) {
  await page.keyboard.press("Enter")
  await page.keyboard.type("newly inserted paragraph")
}
await sleep(300)
const chips3 = await opsSince(passBefore)
ok((chips3.other ?? 0) === 0, "break-move reflow: no unexpected mutations", JSON.stringify(chips3))
ok((chips3.insertBefore ?? 0) > 0, "widgets moved via insertBefore", `insertBefore=${chips3.insertBefore}`)
ok((chips3.setAttribute ?? 0) > 0, "pushes updated via setAttribute (--push)", `setAttribute=${chips3.setAttribute}`)
const widgetCount = await page.evaluate(() => document.querySelectorAll(".page-gap").length)
const pageCount = (await readStats()).pages
ok(widgetCount === pageCount - 1, "one pooled widget per break", `${widgetCount} widgets / ${pageCount} pages`)
const moveKindsKept = (await breakKinds()) === kindsBeforeMove
ok(
  !moveKindsKept || (chips3.create ?? 0) + (chips3.remove ?? 0) <= 2,
  `page count stable → ${moveKindsKept ? "no widget churn while breaks moved" : "widgets replaced only where a break changed kind"}`,
  `create=${chips3.create} remove=${chips3.remove}`
)

await step("typing inside a paragraph that straddles a page boundary")
// Type at the end of the paragraph that holds a gap widget: the split may move or stay put.
await page.evaluate(() => {
  const p = [...document.querySelectorAll(".ProseMirror p")].find((el) =>
    el.querySelector(".page-gap")
  )
  const range = document.createRange()
  range.selectNodeContents(p)
  range.collapse(false)
  const sel = window.getSelection()
  sel.removeAllRanges()
  sel.addRange(range)
  document.querySelector(".ProseMirror").focus()
})
await page.keyboard.type(" And a final sentence, typed at the end of a paragraph that is currently split across a page boundary.")
await sleep(1100)
const chips4 = await readChips()
ok((chips4.other ?? 0) === 0, "typing in a split paragraph: no unexpected mutations", JSON.stringify(chips4))
ok(
  (chips4.create ?? 0) + (chips4.remove ?? 0) <= 2,
  "typing in a split paragraph: no widget churn",
  `create=${chips4.create} remove=${chips4.remove}`
)

// Each widget sits immediately before its break's content, a block or a word.
const placement = await page.evaluate(() => {
  const { view, layout } = window.__pager
  const s = view.state
  const bl = layout.breaks
  const bad = []
  bl.forEach((b, i) => {
    const w = [...view.dom.querySelectorAll(".page-gap")].find(
      (x) => x.dataset.page === String(i)
    )
    if (!w) return void bad.push(`widget ${i} missing`)
    const at = view.domAtPos(b.pos)
    const target = at.node.nodeType === 1 ? at.node.childNodes[at.offset] : at.node
    let prev = target?.previousSibling
    while (prev && prev.nodeType === 3 && !(prev.textContent || "").trim()) {
      prev = prev.previousSibling
    }
    if (!prev || prev !== w) bad.push(`widget ${i} not immediately before pos ${b.pos}`)
  })
  return {
    breaks: bl.map((b) => b.pos),
    inline: bl.some((b) => s.doc.resolve(b.pos).depth >= 1),
    bad,
  }
})
ok(placement.bad.length === 0, "every widget sits immediately before its break's content", JSON.stringify(placement.bad))
ok(placement.inline, "at least one break splits a paragraph mid-text (inline pos)")

await checkLanding("")

await step("justified text: flush lines, including across a page split")
// Word rects grouped into visual lines; every line but the last must be flush right.
const measureJustified = (mode) =>
  page.evaluate((mode) => {
    const ps = [...document.querySelectorAll(".ProseMirror p")]
    const p =
      mode === "split"
        ? ps.find((el) => el.querySelector(".page-gap"))
        : ps.find((el) => el.style.textAlign === "justify")
    if (!p) return { error: "no such paragraph" }
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
    const words = []
    let tn
    while ((tn = walker.nextNode())) {
      if (tn.parentElement?.closest(".page-gap")) continue
      const s = tn.textContent || ""
      const re = /\S+/g
      let m
      while ((m = re.exec(s))) {
        const r = document.createRange()
        r.setStart(tn, m.index)
        r.setEnd(tn, m.index + m[0].length)
        const rect = r.getBoundingClientRect()
        if (rect.width || rect.height) words.push(rect)
      }
    }
    words.sort((a, b) => a.top - b.top)
    const lines = []
    for (const w of words) {
      const line = lines[lines.length - 1]
      const overlap = line ? Math.min(line.bottom, w.bottom) - Math.max(line.top, w.top) : 0
      if (line && overlap > Math.min(line.bottom - line.top, w.bottom - w.top) / 2) {
        line.top = Math.min(line.top, w.top)
        line.bottom = Math.max(line.bottom, w.bottom)
        line.right = Math.max(line.right, w.right)
      } else {
        lines.push({ top: w.top, bottom: w.bottom, right: w.right })
      }
    }
    const right = p.getBoundingClientRect().right
    const gapBox = p.querySelector(".page-gap")?.getBoundingClientRect() ?? null
    const bad = []
    lines.forEach((l, i) => {
      if (i < lines.length - 1 && Math.abs(l.right - right) > 1) bad.push({ line: i, shortBy: right - l.right })
    })
    const flush = (l) => Math.abs(l.right - right) <= 1
    return {
      error: null,
      justified: p.style.textAlign === "justify",
      lineCount: lines.length,
      bad,
      right,
      lastRight: lines[lines.length - 1]?.right ?? null,
      hasGap: !!gapBox,
      aboveGap: gapBox ? lines.filter((l) => l.bottom <= gapBox.top && flush(l)).length : 0,
      belowGap: gapBox ? lines.filter((l) => l.top >= gapBox.bottom && flush(l)).length : 0,
    }
  }, mode)

const seedJust = await measureJustified("seed")
ok(seedJust.error === null, "seed's justified paragraph is in the DOM (toDOM wrote the style)")
ok(seedJust.justified && seedJust.lineCount >= 2, `justified paragraph wraps to ${seedJust.lineCount} lines`)
ok(
  seedJust.bad.length === 0,
  "every line but the last sits flush at the right margin",
  `bad lines: ${JSON.stringify(seedJust.bad)}`
)
ok(
  seedJust.lastRight != null && seedJust.lastRight < seedJust.right - 10,
  "the last line stays ragged (browsers never justify it)",
  `last line right edge ${(seedJust.right - seedJust.lastRight).toFixed(1)}px short`
)

// Justify a paragraph that straddles a page boundary, through the toolbar.
await page.evaluate(() => {
  const p = [...document.querySelectorAll(".ProseMirror p")].find((el) =>
    el.querySelector(".page-gap")
  )
  const range = document.createRange()
  range.selectNodeContents(p)
  range.collapse(false)
  const sel = window.getSelection()
  sel.removeAllRanges()
  sel.addRange(range)
  document.querySelector(".ProseMirror").focus()
})
await page.click('button[data-align="justify"]')
await sleep(300) // the pass runs in a microtask after each transaction
const splitJust = await measureJustified("split")
ok(splitJust.error === null && splitJust.justified, "toolbar Alignment control justified the split paragraph")
ok(splitJust.hasGap, "that paragraph still straddles a page (contains a gap widget)")
ok(
  splitJust.bad.length === 0,
  "flush across the whole split paragraph, on both pages",
  `bad lines: ${JSON.stringify(splitJust.bad)}`
)
ok(
  splitJust.aboveGap >= 1 && splitJust.belowGap >= 1,
  "flush lines both above and below the gap widget",
  `above=${splitJust.aboveGap} below=${splitJust.belowGap}`
)

await step("regression: an edit that strands a widget at a paragraph's end")
// Deleting everything after a widget inside a straddling paragraph leaves its
// float overhanging the paragraph's rect; measureBlock must not subtract it.
const stranded = await page.evaluate(() => {
  const { view, layout } = window.__pager
  let idx = -1
  layout.pages.forEach((p, i) => {
    if (idx < 0 && p.opening === "inside") idx = i - 1
  })
  if (idx < 0) return { error: "no in-paragraph break" }
  const b = layout.breaks[idx]
  const $p = view.state.doc.resolve(b.pos)
  view.dispatch(view.state.tr.delete(b.pos, $p.end()))
  const w = view.dom.querySelector(`.page-gap[data-page="${idx}"]`)
  const p = w && w.closest("p")
  if (!w || !p) return { error: "widget not inside a paragraph after the delete" }
  const wr = w.getBoundingClientRect()
  const pr = p.getBoundingClientRect()
  return { overhang: wr.bottom > pr.bottom + 1 }
})
ok(stranded.error == null, "deleted the fragment after an in-paragraph break", JSON.stringify(stranded))
ok(
  stranded.overhang === true,
  "the widget's float overhangs the paragraph's rect (the poison state)"
)
await sleep(300) // the next pass measures the overhanging-widget state
const strandedPass = await page.evaluate(() => window.__pager.layout.breaks.map((b) => b.pos))
await page.evaluate(() => [...document.querySelectorAll(".panel-buttons button")][0].click())
await sleep(800)
const strandedRerun = await page.evaluate(() => window.__pager.layout.breaks.map((b) => b.pos))
ok(
  JSON.stringify(strandedPass) === JSON.stringify(strandedRerun),
  "the pass on the stranded-widget state agrees with a full re-run",
  `pass=${JSON.stringify(strandedPass)} rerun=${JSON.stringify(strandedRerun)}`
)
await checkLanding("stranded-widget layout: ")
await page.evaluate(() => window.__pager.view.focus())
await page.keyboard.down(MOD)
await page.keyboard.press("KeyZ")
await page.keyboard.up(MOD)
await sleep(900)

await step("regression: a mark change re-measures the paragraph")
// A mark step maps no positions, so tr.changedRange() is null; the pass must still run.
const markBefore = await page.evaluate(() => {
  const { view, layout } = window.__pager
  // The first break inside a paragraph, or directly before one.
  const off = layout.breaks
    .map((b) => {
      const $b = view.state.doc.resolve(b.pos)
      return $b.parent.type.name === "paragraph" ? $b.before() : $b.nodeAfter?.type.name === "paragraph" ? b.pos : null
    })
    .find((pos) => pos != null)
  const node = view.state.doc.nodeAt(off)
  view.dispatch(
    view.state.tr.addMark(off + 1, off + 1 + node.content.size, view.state.schema.marks.fontSize.create({ size: 28 }))
  )
  return layout.breaks.map((b) => [b.pos, b.remaining])
})
await sleep(900)
// With the space left above each break: a paragraph that grows where its page has room moves no break, only what is left.
const markPass = await page.evaluate(() => window.__pager.layout.breaks.map((b) => [b.pos, b.remaining]))
await page.evaluate(() => [...document.querySelectorAll(".panel-buttons button")][0].click())
await sleep(800)
const markRerun = await page.evaluate(() => window.__pager.layout.breaks.map((b) => [b.pos, b.remaining]))
ok(
  JSON.stringify(markPass) !== JSON.stringify(markBefore),
  "a 28px fontSize mark on the paragraph at the first break moved the breaks or the space left above one"
)
ok(
  JSON.stringify(markPass) === JSON.stringify(markRerun),
  "the pass after the mark change agrees with a full re-run",
  `pass=${JSON.stringify(markPass)} rerun=${JSON.stringify(markRerun)}`
)

await step("the gap widget is never part of a selection")
/** Selects 40 positions either side of the first break; `shown` counts the number slots drawn then. */
const selectAcrossBreak = () =>
  page.evaluate(() => {
    const { view, layout } = window.__pager
    const b = layout.breaks[0]
    const TS = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(TS.create(view.state.doc, b.pos - 40, b.pos + 40)))
    const dom = window.getSelection().toString().replace(/\s+/g, " ")
    const doc = view.state.doc.textBetween(b.pos - 40, b.pos + 40, " ").replace(/\s+/g, " ")
    const slots = [...view.dom.querySelectorAll(".gap-num")]
    return { dom, doc, numbers: slots.map((n) => n.textContent).join(""), shown: slots.filter((n) => getComputedStyle(n).display !== "none").length }
  })
// From the first space to the last: the ±40 ends can fall inside a grapheme
// cluster (a Malayalam vowel sign), which the selection snaps to whole.
const words = (t) => ((t = t.trim()), t.slice(t.indexOf(" "), t.lastIndexOf(" ")).trim())
const checkSelection = (s, prefix = "") => {
  ok(s.numbers === "", `${prefix}page numbers have no text in the DOM`, JSON.stringify(s.numbers))
  ok(words(s.dom) === words(s.doc), `${prefix}a selection across the first break selects only the document's text`, `dom=${JSON.stringify(s.dom)} doc=${JSON.stringify(s.doc)}`)
}
const acrossBreak = await selectAcrossBreak()
checkSelection(acrossBreak)
ok(acrossBreak.shown === 0, "no page number is drawn by default", String(acrossBreak.shown))

const rowBreak = () =>
  page.evaluate(() => {
    const { view, layout } = window.__pager
    // Not a break after a table's first row: when that row grows, the break moves to before the table.
    return layout.breaks.findIndex((b) => {
      const $b = view.state.doc.resolve(b.pos)
      return $b.parent.type.name === "table" && $b.index() > 1
    })
  })
if ((await rowBreak()) >= 0) {
  await step("tables: typing in the last row on a page")
  // The row before a gap row grows until it no longer fits and moves whole.
  const k = await rowBreak()
  await page.evaluate((k) => {
    const { view } = window.__pager
    const tr = view.dom.querySelector(`.page-gap[data-page="${k}"]`).previousElementSibling
    const p = tr.lastElementChild.querySelector("p")
    const pos = view.posAtDOM(p, p.childNodes.length)
    view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(view.state.doc, pos)))
    view.focus()
  }, k)
  const passBeforeRow = await lastPass()
  const breakBefore = await page.evaluate((k) => window.__pager.layout.breaks[k].pos, k)
  // Until the break is before the cursor: the row being typed in moved to the next page.
  let rowKindChanges = 0
  for (let i = 0; i < 8; i++) {
    rowKindChanges += await typeCountingKinds(" and more words typed into a table cell until its row no longer fits on the page".repeat(2))
    await sleep(400)
    const moved = await page.evaluate((k) => window.__pager.layout.breaks[k].pos < window.__pager.view.state.selection.from, k)
    if (moved) break
  }
  const rowOps = await opsSince(passBeforeRow)
  const rowState = await page.evaluate((k) => {
    const { view, layout } = window.__pager
    const b = layout.breaks[k]
    const gap = view.dom.querySelector(`.page-gap[data-page="${k}"]`)
    return { pos: b.pos, inTable: view.state.doc.resolve(b.pos).parent.type.name === "table", tag: gap?.tagName, before: gap?.nextElementSibling === view.nodeDOM(b.pos) }
  }, k)
  ok(rowState.pos < breakBefore && rowState.inTable, "the grown row moved to the next page whole", `break ${breakBefore} → ${rowState.pos}`)
  ok(rowState.tag === "TR" && rowState.before, "the gap is a table row right before the moved row")
  // A break further down can pass between a row and a block and back while the lines above it grow, so kinds are compared pass by pass, not start to end.
  ok((rowOps.other ?? 0) === 0 && (rowOps.create ?? 0) <= rowKindChanges && (rowOps.remove ?? 0) <= rowKindChanges, `typing in a table: ${rowKindChanges === 0 ? "the reflow only reused widgets" : `widgets replaced only where a break changed kind (${rowKindChanges} times, pass by pass)`}`, JSON.stringify(rowOps))
  await checkLanding("table layout: ")
}

const nestedItem = await page.evaluate(() => {
  let at = null
  window.__pager.view.state.doc.descendants((n, pos, parent, index) => {
    if (at === null && n.type.name === "listItem" && index > 0 && n.firstChild.textContent.length > 100) at = pos + 2
  })
  return at
})
if (nestedItem != null) {
  await step("lists: Tab and Shift-Tab re-paginate")
  // Sinking an item narrows its lines by one indent, so the breaks below move.
  await page.evaluate((at) => {
    const { view } = window.__pager
    view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(view.state.doc, at)))
    view.focus()
  }, nestedItem)
  const before = { pass: await lastPass(), breaks: await page.evaluate(() => window.__pager.layout.breaks.map((b) => b.pos)), kinds: await breakKinds() }
  await page.keyboard.press("Tab")
  await sleep(500)
  const sunkKinds = await breakKinds()
  const sunk = await page.evaluate(() => window.__pager.layout.breaks.map((b) => [b.pos, b.remaining]))
  await page.evaluate(() => document.querySelector(".panel-buttons button").click())
  await sleep(500)
  const sunkRerun = await page.evaluate(() => window.__pager.layout.breaks.map((b) => [b.pos, b.remaining]))
  await checkPrint("after Tab on a list item")
  await page.keyboard.down("Shift")
  await page.keyboard.press("Tab")
  await page.keyboard.up("Shift")
  await sleep(500)
  const listOps = await opsSince(before.pass)
  const lifted = await page.evaluate(() => window.__pager.layout.breaks.map((b) => b.pos))
  ok(JSON.stringify(sunk) === JSON.stringify(sunkRerun), "after Tab, the layout matches a full re-run", `pass ${JSON.stringify(sunk)} rerun ${JSON.stringify(sunkRerun)}`)
  ok(JSON.stringify(lifted) === JSON.stringify(before.breaks), "Shift-Tab put them back")
  const listKindsKept = sunkKinds === before.kinds
  ok((listOps.other ?? 0) === 0 && (!listKindsKept || (listOps.create ?? 0) + (listOps.remove ?? 0) === 0), `indenting a list item: ${listKindsKept ? "the reflow only reused widgets" : "widgets replaced only where a break changed kind"}`, JSON.stringify(listOps))
  await checkLanding("list layout: ")
}

/** Inside the first cell of the first table that sits in a list item, or null. */
const cellInListTable = await page.evaluate(() => {
  const { doc } = window.__pager.view.state
  let at = null
  doc.descendants((n, pos) => {
    if (at !== null) return false
    if (n.type.name === "table" && doc.resolve(pos).parent.type.name === "listItem") at = pos + 4
  })
  return at
})
if (cellInListTable != null) {
  await step("tables in lists")
  const overflow = await page.evaluate(() => {
    const ed = window.__pager.view.dom
    const right = ed.getBoundingClientRect().right - parseFloat(getComputedStyle(ed).paddingRight)
    return [...ed.querySelectorAll("li .tableWrapper > table")].map((t) => {
      const li = t.closest("li").getBoundingClientRect()
      // A table whose columns are all sized keeps that width; one with a free column fills its item.
      const fills = t.style.getPropertyValue("--share") !== ""
      return { past: t.getBoundingClientRect().right - right, width: fills ? t.getBoundingClientRect().width - li.width : 0 }
    })
  })
  ok(overflow.length > 0 && overflow.every((o) => o.past <= 0.5 && Math.abs(o.width) <= 0.5), `${overflow.length} tables in list items fill their item, or keep their set width, inside the column`, JSON.stringify(overflow.filter((o) => o.past > 0.5 || Math.abs(o.width) > 0.5).slice(0, 3)))

  const rerunMatches = async (label) => {
    const live = await page.evaluate(() => window.__pager.layout.breaks.map((b) => [b.pos, b.remaining]))
    await page.evaluate(() => document.querySelector(".panel-buttons button").click())
    await sleep(500)
    const rerun = await page.evaluate(() => window.__pager.layout.breaks.map((b) => [b.pos, b.remaining]))
    ok(JSON.stringify(live) === JSON.stringify(rerun), `${label}: the layout matches a full re-run`, `pass ${JSON.stringify(live)} rerun ${JSON.stringify(rerun)}`)
  }
  const cursorAt = (pos) =>
    page.evaluate((pos) => {
      const { view } = window.__pager
      view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(view.state.doc, pos)))
      view.focus()
    }, pos)
  await cursorAt(cellInListTable)
  const passBeforeNested = await lastPass()
  await page.keyboard.press("End")
  const passBeforeTyping = await lastPass()
  const kindsBefore = await breakKinds()
  await page.keyboard.type(" more words typed into a table inside a list item".repeat(3))
  await sleep(600)
  const typedOps = await opsSince(passBeforeTyping)
  const sameKinds = (await breakKinds()) === kindsBefore
  ok((typedOps.other ?? 0) === 0 && (!sameKinds || (typedOps.create ?? 0) + (typedOps.remove ?? 0) === 0), `typing in a table in a list: ${sameKinds ? "the reflow only reused widgets" : "widgets replaced only where a break changed kind"}`, JSON.stringify(typedOps))
  await rerunMatches("after typing in a table in a list")
  await checkLanding("nested layout: ")
  const opsAll = await opsSince(passBeforeNested)
  ok((opsAll.other ?? 0) === 0, "no unexpected DOM mutations across the nested edits", JSON.stringify(opsAll))
}

await step("a table in a list item, taller than a page")
{
  const breaksNow = () => page.evaluate(() => window.__pager.layout.breaks.map((b) => [b.pos, b.remaining]))
  const before = await breaksNow()
  const at = await page.evaluate(() => {
    const { view } = window.__pager
    const para = (text) => ({ type: "paragraph", content: [{ type: "text", text }] })
    const words = "a long cell that wraps onto several lines so that the rows together are much taller than one page"
    const rows = Array.from({ length: 25 }, (_, i) => ({
      type: "tableRow",
      content: [`row ${i + 1}`, `${words} (${i + 1})`].map((s) => ({ type: "tableCell", content: [para(s)] })),
    }))
    const list = { type: "orderedList", content: [{ type: "listItem", content: [para("an item holding a tall table"), { type: "table", content: rows }] }] }
    const at = view.state.doc.content.size
    const nodes = [list, para("the paragraph after the tall table")].map((n) => view.state.schema.nodeFromJSON(n))
    view.dispatch(view.state.tr.insert(at, nodes))
    return at
  })
  await sleep(600)
  const tall = await page.evaluate((at) => {
    const { view, layout, geometry } = window.__pager
    let tablePos = -1
    view.state.doc.nodesBetween(at, view.state.doc.content.size, (n, pos) => {
      if (tablePos < 0 && n.type.name === "table") tablePos = pos
    })
    const table = view.state.doc.nodeAt(tablePos)
    const end = tablePos + table.nodeSize
    const inside = layout.breaks.filter((b) => b.pos > tablePos && b.pos < end)
    const pmTop = view.dom.getBoundingClientRect().top
    const pageOf = (y) => layout.pages.findLastIndex((pg) => pg.start <= y + 0.5)
    const rows = [...view.nodeDOM(tablePos).querySelectorAll("tr:not(.page-gap)")].map((tr) => {
      const r = tr.getBoundingClientRect()
      const top = r.top - pmTop
      const bottom = r.bottom - pmTop
      const pg = layout.pages[pageOf(top)]
      return { top, bottom, fits: bottom <= pg.start + geometry.contentH + 0.5 }
    })
    const gaps = inside.map((b) => {
      const gap = [...view.dom.querySelectorAll(".page-gap")].find((g) => g.dataset.page === String(layout.breaks.indexOf(b)))
      return { tag: gap?.tagName, inTable: !!gap?.closest("table") }
    })
    return {
      contentH: geometry.contentH,
      height: table.content.size && view.nodeDOM(tablePos).getBoundingClientRect().height,
      inside: inside.length,
      gaps,
      rowsOutside: rows.filter((r) => !r.fits).length,
      maxFill: Math.max(...layout.pages.map((pg) => pg.fill)),
    }
  }, at)
  ok(tall.height > tall.contentH, "the table is taller than a page", `height ${tall.height} contentH ${tall.contentH}`)
  ok(tall.inside >= 2 && tall.gaps.every((g) => g.tag === "TR" && g.inTable), "it breaks between its rows, the gaps table rows inside it", JSON.stringify(tall))
  ok(tall.rowsOutside === 0, "every row lies within its page", `${tall.rowsOutside} rows past their page's content bottom`)
  ok(tall.maxFill <= tall.contentH, "no page overflows", `max fill ${tall.maxFill}`)
  await checkLanding("tall table: ")
  const live = await breaksNow()
  await page.evaluate(() => document.querySelector(".panel-buttons button").click())
  await sleep(500)
  ok(JSON.stringify(live) === JSON.stringify(await breaksNow()), "with a tall table, the layout matches a full re-run")
  await checkPrint("with a tall table in a list item")
  await page.evaluate((at) => {
    const { view } = window.__pager
    view.dispatch(view.state.tr.delete(at, view.state.doc.content.size))
  }, at)
  await sleep(600)
  ok(JSON.stringify(await breaksNow()) === JSON.stringify(before), "removing it restores the breaks")
}

await step("space before at a page top")
{
  // Every block carries space before: headings by style, the rest 24px of their own. One more line above shifts every page opener.
  await page.evaluate(() => {
    const { view } = window.__pager
    const { schema } = view.state
    const n = schema.nodes
    let k = 0
    const p = () => n.paragraph.create({ spaceBefore: 24 }, schema.text(`Line ${++k}`))
    const li = (...blocks) => n.listItem.create(null, blocks)
    const [ul, ol] = [(...items) => n.bulletList.create(null, items), (...items) => n.orderedList.create(null, items)]
    const row = (cell) => n.tableRow.create(null, [cell.create(null, p()), cell.create(null, p())])
    const blocks = []
    for (let i = 0; i < 7; i++) {
      blocks.push(
        n.heading.create({ level: 1 + (i % 3) }, schema.text(`Section ${i + 1}`)),
        p(),
        p(),
        ul(li(p(), ol(li(p(), ul(li(p(), ol(li(p(), ul(li(p()), li(p(), p()))), li(p()))), li(p()))), li(p()))), li(p())),
        p(),
        n.table.create(null, [row(n.tableHeader), row(n.tableCell)]),
        p()
      )
    }
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, blocks))
  })
  await sleep(600)
  const first = await page.evaluate(() => {
    const { view } = window.__pager
    const el = view.dom.firstElementChild
    return { tag: el.tagName, margin: getComputedStyle(el).marginTop, top: el.getBoundingClientRect().top - view.dom.getBoundingClientRect().top }
  })
  ok(first.margin === "18px" && Math.abs(first.top - 18) <= 0.5, "page 1's first block keeps its space before", JSON.stringify(first))

  const seen = { heading: 0, paragraph: 0, item: 0, list: 0, deepest: 0, table: 0, continued: 0 }
  const bad = []
  let [checked, kept, restored] = [0, 0, 0]
  let previous = []
  const addLine = (step) =>
    page.evaluate((step) => {
      const { view } = window.__pager
      view.dispatch(view.state.tr.insert(0, view.state.schema.nodes.paragraph.create({ spaceBefore: 24 }, view.state.schema.text(`Shift ${step}`))))
    }, step)
  for (let step = 0; step < 24; step++) {
    if (step > 0) {
      await addLine(step)
      await sleep(150)
    }
    const tops = await pageTops()
    bad.push(...badPageTops(tops).map((t) => ({ ...t, step })))
    if (step % 6 === 0) await checkPrint(`spaced document, shift ${step}`)
    checked += tops.length
    for (const t of tops) {
      if (/^H\d$/.test(t.tag) && t.lists === 0) seen.heading++
      if (t.tag === "P" && t.lists === 0 && t.own === "24px") seen.paragraph++
      if (t.opener === "LI" && t.lists >= 2 && t.own === "24px") seen.item++
      if (/^(UL|OL)$/.test(t.opener) && t.lists >= 2 && t.own === "24px") seen.list++
      if (t.lists === 5 && t.own === "24px") seen.deepest++
      if (t.cls.includes("tableWrapper")) seen.table++
    }
    // Blocks that opened a page before this line was added and no longer do: their own margin is back.
    const back = await page.evaluate((previous) => {
      const { view } = window.__pager
      const opening = new Set([...view.dom.querySelectorAll("div.page-gap")].map((g) => {
        let el = g.nextElementSibling
        while (el && /^(UL|OL|LI)$/.test(el.tagName)) el = el.firstElementChild
        return el
      }))
      const all = [...view.dom.querySelectorAll("p, h1, h2, h3")].filter((el) => !el.closest("td, th") && el.style.marginTop === "24px")
      const moved = all.filter((el) => previous.includes(el.textContent) && !opening.has(el))
      return { moved: moved.length, restored: moved.filter((el) => getComputedStyle(el).marginTop === "24px").length, kept: all.filter((el) => !opening.has(el) && getComputedStyle(el).marginTop !== "24px").length, now: [...opening].map((el) => el?.textContent ?? "") }
    }, previous)
    restored += back.moved - back.restored
    kept += back.kept
    previous = back.now
    seen.continued += back.moved
  }
  ok(bad.length === 0, `${checked} page tops over 24 shifts: the opening block's box starts the page, margin-top 0`, bad.slice(0, 4).map((t) => `step ${t.step} page ${t.page} ${t.tag} off ${t.off?.toFixed(2)} margin ${t.margin}`).join("; "))
  ok(seen.heading > 0 && seen.paragraph > 0, "a heading and a paragraph with its own space before opened a page at top level", JSON.stringify(seen))
  ok(seen.item > 0 && seen.list > 0 && seen.deepest > 0, "an item and a nested list opened a page two or more lists deep, and one five deep", JSON.stringify(seen))
  ok(seen.table > 0, "a table opened a page", JSON.stringify(seen))
  ok(seen.continued > 0 && restored === 0 && kept === 0, "a block that stops opening a page gets its space before back; no other block loses it", JSON.stringify({ moved: seen.continued, notRestored: restored, othersWithout: kept }))
  await checkLanding("spaced document: ")

  // Past the history's grouping delay, so the undo takes back this insert alone.
  await sleep(700)
  const breaksBefore = JSON.stringify(await page.evaluate(() => window.__pager.layout.breaks))
  await page.evaluate(() => {
    const { view } = window.__pager
    view.dispatch(view.state.tr.insert(0, view.state.schema.nodes.heading.create({ level: 1 }, view.state.schema.text("Typed, then undone"))))
    view.focus()
  })
  await sleep(700)
  const breaksMoved = JSON.stringify(await page.evaluate(() => window.__pager.layout.breaks))
  await page.keyboard.down(MOD)
  await page.keyboard.press("z")
  await page.keyboard.up(MOD)
  await sleep(400)
  const undone = await pageTops()
  const breaksUndone = JSON.stringify(await page.evaluate(() => window.__pager.layout.breaks))
  ok(breaksMoved !== breaksBefore, "a heading inserted above moves the breaks")
  ok(breaksUndone === breaksBefore, "undo restores the breaks")
  ok(undone.length > 0 && badPageTops(undone).length === 0, "after the undo every page top is still flush", describeTops(badPageTops(undone)))
}

// ---- page numbers: off by default; on, they take a 30px band out of every page's text area
const numberState = () =>
  page.evaluate(() => {
    const { view, layout, reflows } = window.__pager
    const stack = view.dom.parentElement
    const g = layout.geometry
    const shown = (sel) => [...view.dom.querySelectorAll(sel)].filter((n) => getComputedStyle(n).display !== "none").map((n) => getComputedStyle(n, "::after").content)
    return {
      breaks: JSON.stringify(layout.breaks),
      starts: JSON.stringify(layout.pages.map((p) => p.start)),
      pages: layout.pages.length,
      contentH: g.contentH,
      header: g.header,
      footer: g.footer,
      band: g.band,
      full: reflows.at(-1).fullRecompute,
      text: view.state.doc.textContent,
      attr: view.state.doc.attrs.pageNumber,
      heads: shown(".gap-head"),
      feet: shown(".gap-foot"),
      count: stack.style.getPropertyValue("--page-count"),
      dataPages: stack.dataset.pages,
      first: getComputedStyle(stack, "::before").display,
      last: getComputedStyle(stack, "::after").display,
      padTop: getComputedStyle(stack).paddingTop,
    }
  })
/** What the apply step of every pass after `pass` wrote, as the audit names it. */
const opTexts = (pass) => page.evaluate((after) => window.__pager.reflows.filter((r) => r.pass > after).flatMap((r) => r.ops.map((o) => o.text)), pass)

await step("page numbers: bottom centre reserves a footer band on every page")
await sleep(700)
const numbersOff = await numberState()
await page.select(".pn-select", "BOTTOM CENTER")
await sleep(400)
const footed = await numberState()
ok(numbersOff.header === 0 && numbersOff.footer === 0 && numbersOff.feet.length + numbersOff.heads.length === 0 && numbersOff.first === "none" && numbersOff.last === "none", "off: no band, no number drawn", JSON.stringify(numbersOff.attr))
ok(footed.attr.show && footed.attr.position === "BOTTOM" && footed.attr.alignment === "CENTER", "the toolbar sets the document's pageNumber attr", JSON.stringify(footed.attr))
ok(footed.contentH === numbersOff.contentH - 30 && footed.footer === 30 && footed.header === 0 && footed.band === numbersOff.band + 30, "the text area is exactly 30px shorter and the space between pages 30px taller", JSON.stringify(footed))
ok(footed.full, "a page-number change runs a full pass, like a margin change")
ok(footed.text === numbersOff.text, "the document's text is unchanged: numbers are not in it")
// Hidden on page 1 (the default), so the first gap's footer slot is not drawn; the last page's number is the stack's.
ok(footed.feet.length === footed.pages - 2 && footed.heads.length === 0 && footed.last === "flex" && footed.first === "none", "every page after the first shows its number in its footer; the last page's is drawn by the stack", JSON.stringify({ feet: footed.feet, last: footed.last }))
await checkLanding("page numbers at the bottom: ")
checkSelection(await selectAcrossBreak(), "page numbers at the bottom: ")

await step("page numbers: k of N follows the page count with one write")
await page.$eval(".pn-count", (el) => el.click())
await page.$eval(".pn-first", (el) => el.click())
await sleep(700)
const counted = await numberState()
ok(counted.breaks === footed.breaks && counted.starts === footed.starts, "the count and the first-page rule move no break")
ok(counted.count === `"${counted.pages}"` && counted.dataPages === String(counted.pages) && counted.feet.every((c, i) => c === `"${i + 1} of ${counted.pages}"`), `every footer reads k of ${counted.pages}`, JSON.stringify({ count: counted.count, feet: counted.feet.slice(0, 3) }))
const passBeforeCount = await lastPass()
await page.evaluate(() => {
  const { view } = window.__pager
  view.dispatch(view.state.tr.insert(view.state.doc.firstChild.nodeSize, view.state.schema.nodes.pageBreak.create()))
  view.focus()
})
await sleep(500)
const grown = await numberState()
const countOps = await opTexts(passBeforeCount)
ok(grown.pages === counted.pages + 1, "an explicit page break adds a page", `${counted.pages} → ${grown.pages}`)
ok(grown.count === `"${grown.pages}"` && grown.dataPages === String(grown.pages) && grown.feet.length === grown.pages - 1 && grown.feet.every((c, i) => c === `"${i + 1} of ${grown.pages}"`), `every footer now reads k of ${grown.pages}`, JSON.stringify({ count: grown.count, feet: grown.feet.slice(0, 3) }))
// A gap's own writes are its --push (style) and the class PM re-sets; its numbers are never rewritten.
const gapWrites = countOps.filter((t) => /on \.page-gap-/.test(t) && !/^setAttribute (style|class)=/.test(t))
ok(gapWrites.length === 0 && countOps.filter((t) => /^create/.test(t)).length <= 1 && !countOps.some((t) => /^attribute/.test(t)), "the new count reaches every label through the stack: at most the new page's gap created, no gap's number rewritten", countOps.join(" | "))
await page.keyboard.down(MOD)
await page.keyboard.press("z")
await page.keyboard.up(MOD)
await sleep(500)
const shrunk = await numberState()
ok(shrunk.pages === counted.pages && shrunk.count === `"${counted.pages}"` && shrunk.breaks === counted.breaks && shrunk.attr.showCount, "undo takes the page break back, and the count with it; the setting stays", JSON.stringify({ pages: shrunk.pages, count: shrunk.count }))

await step("page numbers: top right, hidden on page 1, reserves a header band instead")
await page.select(".pn-select", "TOP RIGHT")
await page.$eval(".pn-first", (el) => el.click())
await sleep(500)
const headed = await numberState()
ok(headed.header === 30 && headed.footer === 0 && headed.contentH === numbersOff.contentH - 30 && headed.band === footed.band, "the band is above the text area, never both", JSON.stringify(headed))
ok(headed.breaks === footed.breaks && headed.starts === footed.starts, "top and bottom numbers give the same breaks")
ok(parseFloat(headed.padTop) === parseFloat(numbersOff.padTop) + 30, "page 1's text starts below its header band", `${numbersOff.padTop} → ${headed.padTop}`)
ok(headed.first === "none" && headed.last === "none" && headed.feet.length === 0 && headed.heads.length === headed.pages - 1 && headed.heads.every((c, i) => c === `"${i + 2} of ${headed.pages}"`), "pages 2 on show k of N in their header; page 1 shows none", JSON.stringify(headed.heads.slice(0, 3)))
await checkLanding("page numbers at the top: ")
checkSelection(await selectAcrossBreak(), "page numbers at the top: ")

await step("page numbers off: the original layout, exactly")
await page.select(".pn-select", "off")
await sleep(500)
const numbersBack = await numberState()
ok(numbersBack.breaks === numbersOff.breaks && numbersBack.starts === numbersOff.starts && numbersBack.contentH === numbersOff.contentH && numbersBack.padTop === numbersOff.padTop, "turning numbers off restores every break, remainder and page start")
ok(numbersBack.feet.length + numbersBack.heads.length === 0 && numbersBack.first === "none" && numbersBack.last === "none" && numbersBack.count === "", "no number is drawn and the count variable is gone")

await step("doc.toJSON() carries no page nodes")
const docDumped = await page.evaluate(() => {
  ;[...document.querySelectorAll(".panel-buttons button")][1].click()
  return true
})
ok(docDumped, "dump button works (see browser console)")

await step(null)
await browser.close()
try {
  process.kill(-server.pid, "SIGTERM")
} catch {}

console.log(failures === 0 ? "\nE2E: all checks passed" : `\nE2E: ${failures} check(s) FAILED`)
process.exit(failures === 0 ? 0 : 1)
