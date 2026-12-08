/**
 * Cursor and IME stability while a page break moves inside a marked paragraph
 * (node tests/cursor-ime.mjs; SAMPLES=default,hi picks the documents, ONLY=s1|s2|s3 a scenario).
 * Keys are real CDP key events (Input.dispatchKeyEvent through puppeteer's keyboard);
 * compositions are real CDP IME calls (Input.imeSetComposition, Input.insertText).
 * Requires Chrome (CHROME=/path/to/chrome); PORT picks the dev server port.
 */
import { spawn } from "node:child_process"
import puppeteer from "puppeteer-core"

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0
const ok = (cond, label, extra = "") => {
  console.log(`${cond ? "  ✓" : "  ✗"} ${label}${extra ? "  — " + extra : ""}`)
  if (!cond) failures++
}
const info = (label) => console.log(`    ${label}`)

const PORT = process.env.PORT ?? "4183"
const SAMPLES = (process.env.SAMPLES ?? "default,format,hi,hi-unicode,ml").split(",")
const ONLY = process.env.ONLY ?? ""
const CHROME =
  process.env.CHROME ||
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome")
const KEY_WAIT = 30
const COMPOSE = {
  Hindi: "न्यायालयोंकेआदेशानुसारप्रतिवादी",
  Malayalam: "കോടതിയുടെഉത്തരവനുസരിച്ച്പ്രതി",
}

const server = spawn("npx", ["vite", "--port", PORT, "--strictPort"], { stdio: "ignore", detached: true })
const stopServer = () => {
  try {
    process.kill(-server.pid, "SIGTERM")
  } catch {}
}
process.on("exit", stopServer)
for (let i = 0; i < 60; i++) {
  if (await fetch(`http://localhost:${PORT}/`).then((r) => r.ok, () => false)) break
  await sleep(250)
}

const browser = await puppeteer.launch({ executablePath: CHROME, args: ["--no-sandbox", "--disable-gpu"] })

const install = (page) =>
  page.evaluate(() => {
    const { view } = window.__pager
    const t = (window.__t = { start: 0, events: [] })
    for (const type of ["keydown", "compositionstart", "compositionupdate", "compositionend", "beforeinput", "input", "blur", "focus"]) {
      document.addEventListener(
        type,
        (e) => t.events.push({ type, trusted: e.isTrusted, inEditor: view.dom.contains(e.target), detail: e.inputType ?? e.key ?? "", data: e.data ?? "", composing: view.composing }),
        true
      )
    }
    const textOnly = (p) => {
      let only = p.childCount > 0
      p.forEach((n) => (only = only && n.isText))
      return only
    }
    t.snap = () => {
      const { state } = view
      const $s = state.doc.resolve(t.start)
      const para = $s.parent
      const b = window.__pager.layout.breaks.find((b) => b.pos >= t.start - 1 && b.pos <= $s.end())
      let run = null
      para.forEach((n, off) => {
        if (!n.marks.some((m) => m.type.name === "strong" || m.type.name === "fontSize")) return
        run = [run ? run[0] : off, off + n.nodeSize]
      })
      const sel = getSelection()
      let domPos = null
      try {
        domPos = view.posAtDOM(sel.anchorNode, sel.anchorOffset) - t.start
      } catch {}
      const el = view.nodeDOM(t.start - 1)
      const clone = el.cloneNode(true)
      clone.querySelectorAll(".page-gap").forEach((g) => g.remove())
      // Where the break's gap element sits in the paragraph, as a text offset.
      const breaks = window.__pager.layout.breaks
      const gap = b && b.pos >= t.start ? view.dom.querySelector(`.page-gap[data-page="${breaks.indexOf(b)}"]`) : null
      let gapAt = null
      if (gap && el.contains(gap)) {
        const r = document.createRange()
        r.setStart(el, 0)
        r.setEndBefore(gap)
        gapAt = r.toString().length
      }
      const anchorEl = sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement
      const reflows = window.__pager.reflows
      // Wrapper elements and text nodes that were not in the paragraph at the previous snapshot.
      const nodes = []
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!(n.nodeType === 1 ? n : n.parentElement).closest(".page-gap")) nodes.push(n)
      }
      const fresh = nodes.filter((n) => !t.seen?.has(n))
      const caretKept = t.caret === sel.anchorNode
      t.seen = new WeakSet(nodes)
      t.caret = sel.anchorNode
      return {
        from: state.selection.from - t.start,
        to: state.selection.to - t.start,
        text: para.textContent,
        domText: clone.textContent,
        brk: b ? b.pos - t.start : null,
        gapAt,
        gaps: view.dom.querySelectorAll(".page-gap").length,
        // ProseMirror's own widget views in this paragraph, and whether their element is in the document.
        widgets: (el.pmViewDesc?.children ?? []).filter((c) => c.widget).map((c) => `${c.dom.dataset.page}:${c.dom.isConnected ? "attached" : "detached"}`).join(),
        breaks: breaks.length,
        run,
        domIn: view.dom.contains(sel.anchorNode),
        domCollapsed: sel.isCollapsed,
        domPos,
        inGap: !!anchorEl?.closest(".page-gap"),
        focus: view.hasFocus() && document.activeElement === view.dom && document.hasFocus(),
        composing: view.composing,
        holds: window.__pager.holds.length,
        dirty: window.__pager.key.getState(view.state).dirty != null,
        pass: reflows.at(-1)?.pass ?? 0,
        html: el.innerHTML,
        newWrappers: fresh.filter((n) => n.nodeType === 1).length,
        newTexts: fresh.filter((n) => n.nodeType === 3).length,
        caretKept,
      }
    }
    /** The first break inside a text-only paragraph outside any table, with room on both sides. */
    t.pick = () => {
      const { doc } = view.state
      const b = window.__pager.layout.breaks.find((b) => {
        const $b = doc.resolve(b.pos)
        for (let d = $b.depth; d > 0; d--) if ($b.node(d).type.name === "table") return false
        const p = $b.parent
        return p.type.name === "paragraph" && textOnly(p) && $b.parentOffset >= 200 && p.content.size - $b.parentOffset >= 200
      })
      if (!b) return null
      t.start = doc.resolve(b.pos).start()
      return t.snap()
    }
    /** No such paragraph in the sample: a long plain one before the block at the first break. */
    t.build = () => {
      const { doc, schema } = view.state
      let src = ""
      doc.descendants((n) => {
        if (n.type.name === "paragraph" && textOnly(n) && n.textContent.length > src.length) src = n.textContent
      })
      const $b = doc.resolve(window.__pager.layout.breaks[0].pos)
      const at = $b.depth ? $b.before(1) : $b.pos
      const text = (src + " ").repeat(Math.ceil(1500 / (src.length + 1)))
      if (t.built == null) {
        view.dispatch(view.state.tr.insert(at, schema.nodes.paragraph.create(null, schema.text(text))))
        t.built = at
      } else {
        view.dispatch(view.state.tr.insertText(text, t.built + doc.nodeAt(t.built).nodeSize - 1))
      }
    }
    t.mark = (from, to, kinds) => {
      const { schema } = view.state
      const end = view.state.doc.resolve(t.start).end()
      const tr = view.state.tr
      for (const name of ["strong", "em", "fontSize", "underline", "highlight", "textColor"]) tr.removeMark(t.start, end, schema.marks[name])
      const marks = { strong: schema.marks.strong.create(), size: schema.marks.fontSize.create({ size: 20 }), small: schema.marks.fontSize.create({ size: 12 }) }
      for (const k of kinds) tr.addMark(t.start + from, t.start + to, marks[k])
      view.dispatch(tr)
    }
    t.cursor = (off) => {
      view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(view.state.doc, t.start + off)))
      view.focus()
    }
    t.sameLine = (a, b) => Math.abs(view.coordsAtPos(t.start + a).bottom - view.coordsAtPos(t.start + b).bottom) < 8
    t.audit = (after) => {
      const sum = { passes: 0, rewrap: 0, other: 0, others: [], detail: [] }
      const all = window.__pager.reflows
      for (const r of all.filter((r) => r.pass > after)) {
        const was = all.find((p) => p.pass === r.pass - 1)?.breakPositions
        sum.detail.push(`pass ${r.pass} composing=${view.composing} breaks ${was} → ${r.breakPositions}: ${r.ops.map((o) => o.kind + " " + o.text).join(" | ")}`)
        sum.passes++
        sum.rewrap += r.counts.rewrap
        sum.other += r.counts.other
        sum.others.push(...r.ops.filter((o) => o.kind === "other").map((o) => o.text))
      }
      sum.others = [...new Set(sum.others)].slice(0, 5)
      return sum
    }
  })

const snap = (page) => page.evaluate(() => window.__t.snap())
const relation = (s) => (s.brk == null ? "none" : s.brk <= s.run[0] ? "before" : s.brk >= s.run[1] ? "after" : "inside")
const around = (html) => {
  const i = html.indexOf("page-gap")
  return i < 0 ? html.slice(0, 300) : html.slice(Math.max(0, i - 220), i + 320)
}

/** Offset of the end of the k-th word before `at`. */
const wordEnd = (text, at, k) => {
  let i = at
  for (let n = 0; n < k; n++) {
    if (n > 0) while (i > 0 && text[i - 1] !== " ") i--
    while (i > 0 && text[i - 1] === " ") i--
  }
  return i
}
const wordStart = (text, at, k) => {
  let i = wordEnd(text, at, k)
  while (i > 0 && text[i - 1] !== " ") i--
  return i
}
const wordsAfter = (text, at, k) => {
  let i = at
  for (let n = 0; n < k; n++) {
    while (i < text.length && text[i] === " ") i++
    while (i < text.length && text[i] !== " ") i++
  }
  return i
}

/** `n` grapheme clusters before `end`: a caret cannot sit inside a cluster (a consonant and its vowel sign). */
const clustersBack = (text, end, n) => {
  const starts = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text.slice(0, end))].map((g) => g.index)
  return n ? starts.at(-n) : end
}

const open = async (sample) => {
  const page = await browser.newPage()
  page.on("console", (m) => {
    if (m.type() === "error") console.log("  [console.error]", m.text())
  })
  page.on("pageerror", (e) => console.log("  [pageerror]", e.message))
  await page.goto(`http://localhost:${PORT}/${sample === "default" ? "" : `?lang=${sample}`}`, { waitUntil: "networkidle0" })
  await sleep(1200)
  await page.bringToFront()
  await install(page)
  let s = await page.evaluate(() => window.__t.pick())
  let built = false
  for (let i = 0; i < 6 && !s; i++) {
    built = true
    await page.evaluate(() => window.__t.build())
    await sleep(400)
    s = await page.evaluate(() => window.__t.pick())
  }
  return { page, s, built }
}

/** Marks the run `runOf` picks around the break, again (attempt i) if the marks moved the break off it. */
const prepare = async (page, s, kinds, runOf, fits) => {
  const tried = []
  for (let i = 0; i < 6 && s.brk != null; i++) {
    const [a, b] = runOf(s.text, s.brk, i)
    await page.evaluate((a, b, kinds) => window.__t.mark(a, b, kinds), a, b, kinds)
    await sleep(300)
    s = await snap(page)
    if (s.brk != null && s.run && fits(s)) return s
    tried.push(`run ${a}-${b} ${JSON.stringify(s.text.slice(a, b))} → break ${s.brk}`)
  }
  info(`no stable stimulus: ${tried.join("; ")}`)
  return null
}

const check = (s, want, prev, label, errs, gapErrs = errs) => {
  const bad = []
  const gap = []
  if (s.from !== want.pos || s.to !== want.pos) bad.push(`PM selection ${s.from}-${s.to}, expected a cursor at ${want.pos}`)
  if (!s.domIn) bad.push("DOM selection is outside the editor")
  if (!s.domCollapsed) bad.push("DOM selection is not collapsed")
  if (s.inGap) bad.push("DOM selection is inside a .page-gap")
  if (s.domPos !== s.from) bad.push(`DOM selection maps to ${s.domPos}, PM cursor is ${s.from}`)
  if (!s.focus) bad.push("editor lost focus")
  if (s.text !== want.text) {
    let i = 0
    while (s.text[i] === want.text[i]) i++
    bad.push(`text differs at ${i}: got ${JSON.stringify(s.text.slice(i - 8, i + 24))} expected ${JSON.stringify(want.text.slice(i - 8, i + 24))}`)
  }
  if (s.domText !== s.text) bad.push("DOM text differs from the document text")
  if (s.gaps !== s.breaks) gap.push(`${s.gaps} gap elements in the DOM for ${s.breaks} breaks (ProseMirror's widget views in the paragraph: ${s.widgets || "none"})`)
  if (s.brk != null && s.brk >= 0 && s.gapAt !== s.brk) gap.push(`the break's gap sits at text offset ${s.gapAt}, the break is at ${s.brk}`)
  if (want.composing != null && s.composing !== want.composing) bad.push(`view.composing=${s.composing}, expected ${want.composing}`)
  if (gapErrs === errs) bad.push(...gap)
  else if (gap.length) gapErrs.push({ label, bad: gap, brk: [prev.brk, s.brk] })
  if (bad.length) errs.push({ label, bad, brk: [prev.brk, s.brk], before: around(prev.html), after: around(s.html) })
}

/** Presses `key` up to `max` times; `until` sees the trace and stops the loop. */
const press = async (page, st, key, max, until) => {
  for (let n = 0; n < max; n++) {
    const prev = st.s
    await page.keyboard.press(key)
    await sleep(KEY_WAIT)
    const s = await snap(page)
    let mapped = prev.brk
    if (key === "Backspace") {
      st.text = st.text.slice(0, st.pos - 1) + st.text.slice(st.pos)
      if (mapped != null && mapped >= st.pos) mapped--
      st.pos--
    } else {
      st.text = st.text.slice(0, st.pos) + key + st.text.slice(st.pos)
      if (mapped != null && mapped > st.pos) mapped++
      st.pos++
    }
    st.keys++
    check(s, st, prev, `key ${st.keys} (${key})`, st.errs)
    const step = { key, moved: s.brk !== mapped, side: s.brk != null && s.brk <= s.from ? "before" : "after", from: prev.run ? relation(prev) : "", to: s.run ? relation(s) : "" }
    if (step.moved) st.moves++
    st.newWrappers += s.newWrappers
    st.newTexts += s.newTexts
    if (!s.caretKept) st.caretSwaps++
    if (step.from !== step.to) st.transitions.push(`${step.from}→${step.to}`)
    st.trace.push(step)
    st.s = s
    if (until(st)) break
  }
}

const start = async (page, s, off) => {
  await page.evaluate((off) => window.__t.cursor(off), off)
  await sleep(100)
  s = await snap(page)
  await page.evaluate(() => (window.__t.events.length = 0))
  return { s, pos: off, text: s.text, keys: 0, moves: 0, newWrappers: 0, newTexts: 0, caretSwaps: 0, trace: [], transitions: [], errs: [], pass: s.pass, first: s }
}

const report = async (page, st, label) => {
  ok(st.errs.length === 0, `${label}: cursor, DOM selection, focus, text and gap placement held on all ${st.keys} keystrokes`, st.errs.length ? `${st.errs.length} failed` : "")
  for (const e of st.errs.slice(0, 3)) {
    info(`${e.label}, break ${e.brk[0]} → ${e.brk[1]}: ${e.bad.join("; ")}`)
    info(`DOM before: ${e.before}`)
    info(`DOM after:  ${e.after}`)
  }
  const events = await page.evaluate(() => window.__t.events)
  const keydowns = events.filter((e) => e.type === "keydown" && e.inEditor)
  ok(keydowns.length === st.keys && keydowns.every((e) => e.trusted), `${label}: every keystroke was a trusted keydown`, `${keydowns.length} keydown / ${st.keys} keys`)
  const audit = await page.evaluate((p) => window.__t.audit(p), st.pass)
  info(`break moved ${st.moves}×; DOM rebuilt in the paragraph: ${st.newWrappers} wrapper elements, ${st.newTexts} text nodes; the caret's DOM node was replaced ${st.caretSwaps}×`)
  info(`audit over ${audit.passes} passes: rewrap=${audit.rewrap} other=${audit.other}${audit.others.length ? " " + JSON.stringify(audit.others) : ""}`)
  return audit
}

const scenario1 = async (sample) => {
  const variants = [
    { kinds: ["strong"], back: 1, inWord: 0 },
    { kinds: ["size"], back: 3, inWord: 2 },
    { kinds: ["strong", "size"], back: 1, inWord: 0 },
    { kinds: ["strong", "size"], back: 3, inWord: 2 },
  ]
  for (const v of variants) {
    const name = `[${sample}] s1 ${v.kinds.join("+")} run, cursor ${v.inWord ? "inside a word" : "at the end of the last word"} on the page's last line`
    console.log(`— ${name}`)
    const { page, s: picked, built } = await open(sample)
    const s = picked && (await prepare(page, picked, v.kinds, (text, brk) => [wordStart(text, brk, 8), wordsAfter(text, brk, 8)], (s) => s.run[0] < wordStart(s.text, s.brk, 4) && s.brk < s.run[1]))
    ok(!!s, `a split paragraph with the break inside the marked run${built ? " (built by the test)" : ""}`)
    if (!s) {
      await page.close()
      continue
    }
    const off = clustersBack(s.text, wordEnd(s.text, s.brk, v.back), v.inWord)
    const st = await start(page, s, off)
    ok(st.s.domPos === off && st.s.from === off, "the browser put the caret where the test asked", `asked ${off}, PM ${st.s.from}, DOM ${st.s.domPos}`)
    ok(await page.evaluate((a, b) => window.__t.sameLine(a, b), off, s.brk - 1), "the cursor is on the last line before the break, inside the run", `cursor ${off}, break ${s.brk}, run ${s.run}`)
    let crossed = -1
    await press(page, st, "x", 160, (st) => {
      if (crossed < 0 && st.trace.at(-1).side === "before") crossed = st.keys
      return crossed >= 0 && st.keys >= crossed + 3
    })
    ok(st.moves > 0, "typing moved the break", `${st.moves} moves in ${st.keys} keys`)
    ok(crossed >= 0, "the break crossed the cursor (the word being typed went to the next page)", `after ${crossed} keys`)
    const typed = st.keys
    await press(page, st, "Backspace", typed, () => false)
    ok(st.text === st.first.text && st.s.brk === st.first.brk, "Backspace over the typed text put the text and the break back", `break ${st.first.brk} → ${st.s.brk}`)
    await report(page, st, "typing then Backspace")
    await page.close()
  }
}

const scenario3 = async (sample) => {
  const variants = [
    { kinds: ["strong"], words: 3 },
    { kinds: ["strong", "size"], words: 3 },
    { kinds: ["strong"], words: 1 },
    { kinds: ["small"], words: 1 },
  ]
  for (const v of variants) {
    const name = `[${sample}] s3 ${v.kinds.join("+")} run of ${v.words} word${v.words > 1 ? "s" : ""} ending at the break or a word before it, typing before it`
    console.log(`— ${name}`)
    const { page, s: picked, built } = await open(sample)
    const s = picked && (await prepare(page, picked, v.kinds, (text, brk, i) => [wordStart(text, brk, v.words + (i >> 1)), wordEnd(text, brk, 1 + (i >> 1))], (s) => relation(s) === "after" && s.brk - s.run[1] <= 25))
    ok(!!s, `a split paragraph with the break after the marked run, on its line${built ? " (built by the test)" : ""}`)
    if (!s) {
      await page.close()
      continue
    }
    const off = clustersBack(s.text, wordEnd(s.text, s.run[0], 2), 1)
    const st = await start(page, s, off)
    ok(st.s.domPos === off && st.s.from === off, "the browser put the caret where the test asked", `asked ${off}, PM ${st.s.from}, DOM ${st.s.domPos}`)
    let reached = -1
    await press(page, st, "x", 200, (st) => {
      if (reached < 0 && st.trace.at(-1).to === "before") reached = st.keys
      return reached >= 0 && st.keys >= reached + 2
    })
    const typing = [...st.transitions]
    const typed = st.keys
    st.transitions = []
    await press(page, st, "Backspace", typed, () => false)
    const deleting = st.transitions
    if (v.words > 1) {
      ok(typing.includes("after→inside"), "typing moved the break into the run", typing.join(" "))
      ok(typing.includes("inside→before"), "typing moved the break out of the run, to before it", typing.join(" "))
      ok(deleting.includes("before→inside") && deleting.includes("inside→after"), "Backspace moved it back into the run and out after it", deleting.join(" "))
    } else {
      ok(typing.includes("after→before"), "typing moved the break across the whole run", typing.join(" "))
      ok(deleting.includes("before→after"), "Backspace moved it back across the whole run", deleting.join(" "))
    }
    ok(st.text === st.first.text && st.s.brk === st.first.brk, "Backspace over the typed text put the text and the break back", `break ${st.first.brk} → ${st.s.brk}`)
    await report(page, st, "typing then Backspace before the run")
    await page.close()
  }
}

const scenario2 = async (sample) => {
  const variants = [
    { script: "Hindi", back: 1, end: "commit" },
    { script: "Hindi", back: 3, end: "commit" },
    { script: "Malayalam", back: 1, end: "commit" },
    { script: "Malayalam", back: 3, end: "commit" },
    { script: "Hindi", back: 1, end: "cancel" },
    { script: "Hindi", back: 1, end: "commit", plain: true },
    { script: "Hindi", back: 3, end: "commit", plain: true },
  ]
  for (const v of variants) {
    const name = `[${sample}] s2 ${v.script} composition at the end of word ${v.back} before the break, ${v.plain ? "unmarked text" : "strong+size run"}, ${v.end}`
    console.log(`— ${name}`)
    const { page, s: picked, built } = await open(sample)
    const s = picked && (v.plain ? picked : await prepare(page, picked, ["strong", "size"], (text, brk) => [wordStart(text, brk, 8), wordsAfter(text, brk, 8)], (s) => s.run[0] < wordStart(s.text, s.brk, 4) && s.brk < s.run[1]))
    ok(!!s, `a split paragraph with the break inside the ${v.plain ? "text" : "marked run"}${built ? " (built by the test)" : ""}`)
    if (!s) {
      await page.close()
      continue
    }
    const cdp = await page.createCDPSession()
    const st = await start(page, s, wordEnd(s.text, s.brk, v.back))
    ok(st.s.domPos === st.pos && st.s.from === st.pos, "the browser put the caret where the test asked", `asked ${st.pos}, PM ${st.s.from}, DOM ${st.s.domPos}`)
    // Real keys up to one character short of the break moving, so a short composition moves it.
    await press(page, st, "x", 160, (st) => st.trace.at(-1).moved)
    await press(page, st, "Backspace", 3, (st) => st.trace.at(-1).moved)
    ok(st.errs.length === 0 && st.moves === 2, "real keys brought the line to one character short of the break moving", `${st.keys} keys, ${st.moves} moves`)

    const base = st.text
    const at = st.pos
    const chars = [...COMPOSE[v.script]]
    const errs = []
    const gapErrs = []
    let composed = ""
    let movedAt = -1
    let heldAt = -1
    let prev = st.s
    const brk0 = prev.brk
    const holds0 = prev.holds
    const rebuilt = { wrappers: 0, texts: 0, caretSwaps: 0 }
    for (let i = 0; i < chars.length; i++) {
      composed += chars[i]
      await cdp.send("Input.imeSetComposition", { text: composed, selectionStart: composed.length, selectionEnd: composed.length })
      await sleep(60)
      const cur = await snap(page)
      check(cur, { pos: at + composed.length, text: base.slice(0, at) + composed + base.slice(at), composing: true }, prev, `composition step ${i + 1} (${JSON.stringify(composed)})`, errs, gapErrs)
      const mapped = brk0 > at ? brk0 + composed.length : brk0
      if (movedAt < 0 && cur.brk !== mapped) movedAt = i + 1
      if (heldAt < 0 && cur.holds > holds0) heldAt = i + 1
      rebuilt.wrappers += cur.newWrappers
      rebuilt.texts += cur.newTexts
      if (i > 0 && !cur.caretKept) rebuilt.caretSwaps++
      prev = cur
      if (heldAt > 0 && i + 1 >= heldAt + 3) break
    }
    ok(heldAt > 0, "a pass wanted to move the break into the composed text and was held", heldAt > 0 ? `from step ${heldAt}, ${prev.holds - holds0} pass(es) held` : "no pass was held")
    ok(movedAt < 0, "the break stayed where it was while the composition was open", movedAt > 0 ? `moved at step ${movedAt}` : `break at ${prev.brk}`)
    const steps = composed.length
    const kept = composed.length
    if (v.end === "commit") {
      await cdp.send("Input.insertText", { text: composed })
    } else {
      composed = ""
      await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 })
    }
    await sleep(400)
    const done = await snap(page)
    check(done, { pos: at + composed.length, text: base.slice(0, at) + composed + base.slice(at), composing: false }, prev, v.end, errs, gapErrs)
    if (v.end === "commit") {
      const mappedEnd = brk0 > at ? brk0 + kept : brk0
      ok(done.brk !== mappedEnd && done.dirty === false, "the held pass ran when the composition ended: the break moved", `break ${mappedEnd} → ${done.brk}`)
    } else {
      ok(done.brk === brk0 && done.dirty === false, "after the cancel the break is back where it started", `break ${brk0} → ${done.brk}`)
    }
    ok(gapErrs.length === 0, "the break's gap element stayed in the DOM, at the break, on every composition step", gapErrs.length ? `${gapErrs.length} steps failed; first: ${gapErrs[0].label}, break ${gapErrs[0].brk[0]} → ${gapErrs[0].brk[1]}: ${gapErrs[0].bad.join("; ")}; last: ${gapErrs.at(-1).label}` : "")
    ok(errs.length === 0, `text, cursor, DOM selection, focus and view.composing held on every composition step and after the ${v.end}`, errs.length ? `${errs.length} failed` : `${steps} code units composed`)
    for (const e of errs.slice(0, 3)) {
      info(`${e.label}, break ${e.brk[0]} → ${e.brk[1]}: ${e.bad.join("; ")}`)
      info(`DOM before: ${e.before}`)
      info(`DOM after:  ${e.after}`)
    }
    const events = await page.evaluate(() => window.__t.events)
    // Chrome dispatches compositionend with isTrusted=false, in a bare textarea too, so it is counted regardless.
    const count = (type) => events.filter((e) => e.type === type && (e.trusted || type === "compositionend") && e.inEditor).length
    if (process.env.EVENTS) for (const e of events.filter((e) => e.type !== "keydown")) info(`${e.type} ${e.detail} ${JSON.stringify(e.data)} composing=${e.composing} trusted=${e.trusted} inEditor=${e.inEditor}`)
    ok(count("compositionstart") === 1 && count("compositionend") === 1 && count("compositionupdate") >= heldAt, "one compositionstart and one compositionend: never aborted or restarted", `start=${count("compositionstart")} update=${count("compositionupdate")} end=${count("compositionend")}`)

    // The cursor is still usable: a real key lands right after the composed text.
    info(`DOM rebuilt in the paragraph while composing: ${rebuilt.wrappers} wrapper elements, ${rebuilt.texts} text nodes; the composing text node was replaced ${rebuilt.caretSwaps}×`)
    const after = { s: done, pos: done.from, text: done.text, keys: 0, moves: 0, newWrappers: 0, newTexts: 0, caretSwaps: 0, trace: [], transitions: [], errs: [] }
    await press(page, after, "y", 2, () => false)
    ok(done.from === at + composed.length && after.errs.length === 0, "real keys typed next land right after the composed text", after.errs[0]?.bad.join("; ") ?? "")
    const audit = await page.evaluate((p) => window.__t.audit(p), st.pass)
    info(`audit over ${audit.passes} passes: rewrap=${audit.rewrap} other=${audit.other}${audit.others.length ? " " + JSON.stringify(audit.others) : ""}`)
    if (process.env.EVENTS) for (const d of audit.detail) info(d)
    await cdp.detach()
    await page.close()
  }
}

try {
  for (const sample of SAMPLES) {
    if (!ONLY || ONLY === "s1") await scenario1(sample)
    if (!ONLY || ONLY === "s2") await scenario2(sample)
    if (!ONLY || ONLY === "s3") await scenario3(sample)
  }
} finally {
  await browser.close()
  stopServer()
}

console.log(failures === 0 ? "\ncursor-ime: all checks passed" : `\ncursor-ime: ${failures} check(s) FAILED`)
process.exit(failures === 0 ? 0 : 1)
