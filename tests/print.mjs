/**
 * Print (npm run build && npm run print): every sample at every margin
 * preset, then after edits, through the print check (print-check.mjs).
 * Requires google-chrome on PATH (or CHROME=/path/to/chrome); PORT picks the
 * preview port; PRINT_SAMPLES=table,hi limits the samples; PRINT_PDF_DIR
 * keeps the PDFs.
 */
import { spawn } from "node:child_process"
import puppeteer from "puppeteer-core"
import { makePrintCheck } from "./print-check.mjs"

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0
let passes = 0
const ok = (cond, label, extra = "") => {
  if (cond) passes++
  else failures++
  if (!cond || process.env.VERBOSE) console.log(`${cond ? "  ✓" : "  ✗"} ${label}${!cond && extra ? "  — " + extra : ""}`)
}

const PORT = process.env.PORT ?? "4181"
const server = spawn("npx", ["vite", "preview", "--port", PORT, "--strictPort"], { stdio: "ignore", detached: true })
await sleep(1500)
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-gpu"],
})
try {
  const page = await browser.newPage()
  page.on("console", (m) => m.type() === "error" && console.log("  [console.error]", m.text()))
  page.on("pageerror", (e) => console.log("  [pageerror]", e.message))
  const checkPrint = makePrintCheck({ browser, page, port: PORT, ok })
  const SAMPLES = (process.env.PRINT_SAMPLES ?? "default,table,nested,format,hi,mixed,merged,list").split(",").filter(Boolean)
  const open = async (sample) => {
    await page.goto(`http://localhost:${PORT}/${sample === "default" ? "" : `?lang=${sample}`}`, { waitUntil: "networkidle0" })
    await page.evaluate(() => Promise.all([document.fonts.load('16px "Kruti Dev"'), document.fonts.load("16px Gayathri", "മ")]))
    await sleep(1000)
  }
  const section = async (title, run) => {
    const before = failures
    await run()
    console.log(`${failures === before ? "✓" : "✗"} ${title}`)
  }

  const MOD = process.platform === "darwin" ? "Meta" : "Control"
  const cursor = (from, to = from) =>
    page.evaluate(([from, to]) => {
      const { view } = window.__pager
      view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(view.state.doc, from, to)))
      view.focus()
    }, [from, to])
  /** A doc position by name: see the cases below. */
  const find = (what) =>
    page.evaluate((what) => {
      const { view, layout } = window.__pager
      const { doc } = view.state
      let at = null
      const first = (test) => doc.descendants((n, pos, parent, index) => (at === null && test(n, pos, parent, index) ? ((at = pos), false) : at === null))
      if (what === "split") {
        const b = layout.breaks.find((b) => doc.resolve(b.pos).parent.type.name === "paragraph")
        return b ? doc.resolve(b.pos).end() : null
      }
      if (what === "break") return layout.breaks[0]?.pos ?? null
      if (what === "paragraphs") {
        const tops = []
        doc.forEach((n, offset) => n.type.name === "paragraph" && n.content.size > 40 && tops.push([offset + 20, offset + n.nodeSize]))
        const i = Math.floor(tops.length / 2)
        return tops.length > 3 ? [tops[i][0], tops[i + 1][1] - 20] : null
      }
      if (what === "cell") first((n) => n.type.name === "tableCell" && n.attrs.rowspan === 1)
      if (what === "item") first((n, pos, parent, index) => n.type.name === "listItem" && index > 0)
      if (what === "top") first((n, pos, parent) => n.type.name === "paragraph" && parent === doc && n.content.size > 200)
      return at
    }, what)
  const settle = () => sleep(500)

  for (const sample of SAMPLES) {
    await open(sample)
    for (const preset of ["normal", "narrow", "moderate", "wide"]) {
      await section(`${sample}, ${preset} margins`, async () => {
        await page.select(".margins-select", preset)
        await settle()
        await checkPrint(`${sample} ${preset}`)
      })
    }
    await page.select(".margins-select", "normal")
    await settle()

    const edit = (title, run) =>
      section(`${sample}, after ${title}`, async () => {
        if ((await run()) === false) return void console.log(`  · ${sample}: nothing to do for ${title}`)
        await settle()
        await checkPrint(`${sample} after ${title}`)
      })

    await edit("typing at the end of a split paragraph", async () => {
      const at = (await find("split")) ?? (await find("top"))
      if (at == null) return false
      await cursor(at)
      await page.keyboard.type(" Typed words that push the lines below them down the page, and the breaks with them.".repeat(3))
    })
    await edit("Enter, an empty paragraph and a hard break", async () => {
      const at = await find("top")
      if (at == null) return false
      await cursor(at + 120)
      await page.keyboard.press("Enter")
      await page.keyboard.press("Enter")
      await page.keyboard.type("A line that ends in a hard break")
      await page.keyboard.down("Shift")
      await page.keyboard.press("Enter")
      await page.keyboard.up("Shift")
    })
    await edit("deleting across two paragraphs", async () => {
      const range = await find("paragraphs")
      if (!range) return false
      await cursor(...range)
      await page.keyboard.press("Backspace")
    })
    await edit("bold across the first page break", async () => {
      const at = await find("break")
      if (at == null) return false
      const size = await page.evaluate(() => window.__pager.view.state.doc.content.size)
      await cursor(Math.max(1, at - 300), Math.min(size - 1, at + 300))
      await page.click('#toolbar button[title^="Bold"]')
    })
    await edit("a larger font size across the first page break", async () => {
      const at = await find("break")
      if (at == null) return false
      const size = await page.evaluate(() => window.__pager.view.state.doc.content.size)
      await cursor(Math.max(1, at - 200), Math.min(size - 1, at + 200))
      await page.select('#toolbar select[title="Font size"]', "20")
    })
    await edit("underline, highlight and colour removed and set", async () => {
      const at = await find("break")
      if (at == null) return false
      const size = await page.evaluate(() => window.__pager.view.state.doc.content.size)
      await cursor(Math.max(1, at - 150), Math.min(size - 1, at + 150))
      await page.click('#toolbar button[title="Underline"]')
      await page.click('#toolbar button[title="Highlight"]')
    })
    await edit("justify, line height 2 and space before on the block at the first break", async () => {
      const at = await find("break")
      if (at == null) return false
      await cursor(at)
      await page.click('#toolbar button[data-align="justify"]')
      await page.select('#formatbar select[title="Line height"]', "2")
      await page.select('#formatbar select[title="Space before the block"]', "24")
    })
    await edit("inserting a table and adding rows to it", async () => {
      const at = await find("top")
      if (at == null) return false
      await cursor(at)
      await page.click(".insert-table")
      for (let i = 0; i < 14; i++) {
        await page.keyboard.type(`cell ${i} with enough words in it to wrap onto a second line of its column`)
        await page.keyboard.press("Tab")
      }
    })
    await edit("a table row added by Tab from the last cell of an existing table", async () => {
      const at = await find("cell")
      if (at == null) return false
      const last = await page.evaluate((at) => {
        const { doc } = window.__pager.view.state
        const $c = doc.resolve(at + 2)
        for (let d = $c.depth; d > 0; d--) if ($c.node(d).type.name === "table") return $c.end(d) - 4
        return null
      }, at)
      await cursor(last)
      await page.keyboard.press("Tab")
      await page.keyboard.type("a new last row")
    })
    await edit("a citation and a template variable inserted", async () => {
      const at = await find("split")
      if (at == null) return false
      await cursor(at)
      await page.click(".insert-citation")
      await page.click(".insert-variable")
    })
    await edit("list indent (Tab on an item)", async () => {
      let at = await find("item")
      if (at == null) {
        const range = await find("paragraphs")
        if (!range) return false
        await cursor(...range)
        await page.click(".ordered-list")
        await settle()
        at = await find("item")
      }
      if (at == null) return false
      await cursor(at + 2)
      await page.keyboard.press("Tab")
    })
    await edit("an explicit page break", async () => {
      const at = await find("top")
      if (at == null) return false
      await cursor(at + 60)
      await page.keyboard.down(MOD)
      await page.keyboard.press("Enter")
      await page.keyboard.up(MOD)
    })
    for (const preset of ["narrow", "wide", "moderate", "normal"]) {
      await edit(`the edits, switched to ${preset} margins`, async () => {
        await page.select(".margins-select", preset)
      })
    }
    await edit("undoing the last five steps", async () => {
      await page.focus(".ProseMirror")
      for (let i = 0; i < 5; i++) {
        await page.keyboard.down(MOD)
        await page.keyboard.press("KeyZ")
        await page.keyboard.up(MOD)
      }
    })
  }

  // ---- page numbers: every option, at margins with and without room above and below the text
  const setAttr = (name, value) =>
    page.evaluate(([name, value]) => {
      const { view } = window.__pager
      view.dispatch(view.state.tr.setDocAttribute(name, value))
    }, [name, value])
  const layoutNow = () =>
    page.evaluate(() => {
      const { layout } = window.__pager
      return { breaks: JSON.stringify(layout.breaks), starts: JSON.stringify(layout.pages.map((p) => p.start)), pages: layout.pages.length, contentH: layout.geometry.contentH }
    })
  const NUMBERS_OFF = { show: false, showCount: false, showOnFirstPage: false, position: null, alignment: null }
  const NUMBER_MARGINS = {
    normal: { top: 1, right: 1, bottom: 1, left: 1 },
    narrow: { top: 0.5, right: 0.5, bottom: 0.5, left: 0.5 },
    "no top or bottom": { top: 0, right: 1, bottom: 0, left: 1 },
  }
  for (const sample of ["default", "table", "nested", "merged"].filter((s) => SAMPLES.includes(s))) {
    await open(sample)
    for (const [name, margins] of Object.entries(NUMBER_MARGINS)) {
      await section(`${sample}, ${name} margins, page numbers in every position, alignment and label`, async () => {
        await setAttr("margins", margins)
        await setAttr("pageNumber", NUMBERS_OFF)
        await settle()
        const off = await layoutNow()
        await checkPrint(`${sample} ${name} numbers off`)
        let first = null
        for (const position of ["TOP", "BOTTOM"]) {
          for (const alignment of ["LEFT", "CENTER", "RIGHT"]) {
            for (const showCount of [false, true]) {
              for (const showOnFirstPage of [false, true]) {
                const at = `${sample} ${name} ${position} ${alignment}${showCount ? " of N" : ""}${showOnFirstPage ? " page 1 too" : ""}`
                await setAttr("pageNumber", { show: true, showCount, showOnFirstPage, position, alignment })
                await sleep(150)
                const on = await layoutNow()
                first ??= on
                ok(on.contentH === off.contentH - 30, `${at}: the text area is exactly 30px shorter`, `${off.contentH} → ${on.contentH}`)
                ok(on.breaks === first.breaks && on.starts === first.starts, `${at}: the same breaks and page starts as every other numbered layout`)
                await checkPrint(at)
              }
            }
          }
        }
        ok(first.pages >= off.pages && first.breaks !== off.breaks, `${sample} ${name}: the band moves the breaks`, `${off.pages} → ${first.pages} pages`)
        await setAttr("pageNumber", NUMBERS_OFF)
        await settle()
        const back = await layoutNow()
        ok(JSON.stringify(back) === JSON.stringify(off), `${sample} ${name}: numbers off restores every break, remainder and page start`)
        await checkPrint(`${sample} ${name} numbers off again`)
      })
    }
    await setAttr("margins", NUMBER_MARGINS.normal)
    for (const position of ["TOP", "BOTTOM"]) {
      await section(`${sample}, k of N at the ${position.toLowerCase()} follows the page count`, async () => {
        await setAttr("pageNumber", { show: true, showCount: true, showOnFirstPage: true, position, alignment: "RIGHT" })
        await settle()
        const before = await layoutNow()
        const r0 = await checkPrint(`${sample} ${position} of ${before.pages}`)
        await settle()
        await page.evaluate(() => {
          const { view } = window.__pager
          view.dispatch(view.state.tr.insert(view.state.doc.firstChild.nodeSize, view.state.schema.nodes.pageBreak.create()))
          view.focus()
        })
        await settle()
        const grown = await layoutNow()
        ok(grown.pages > before.pages, `${sample} ${position}: an explicit break adds a page`, `${before.pages} → ${grown.pages}`)
        const r1 = await checkPrint(`${sample} ${position} of ${grown.pages}`)
        const labels = (r) => [r.m.editor, r.m.sheets].map((side) => side.map((p) => p.nums[0]?.label).join("|"))
        const want = (n) => Array.from({ length: n }, (_, k) => `${k + 1} of ${n}`).join("|")
        ok(labels(r0).every((l) => l === want(before.pages)) && labels(r1).every((l) => l === want(grown.pages)), `${sample} ${position}: every label reads k of N in the editor and in print, before and after`, JSON.stringify(labels(r1)))
        await page.keyboard.down(MOD)
        await page.keyboard.press("KeyZ")
        await page.keyboard.up(MOD)
        await settle()
        const undone = await layoutNow()
        ok(JSON.stringify(undone) === JSON.stringify(before), `${sample} ${position}: undo takes the page back`)
        await checkPrint(`${sample} ${position} of ${undone.pages} again`)
      })
    }
    await setAttr("pageNumber", NUMBERS_OFF)
  }

  // ---- documents built for print: what the unit-test fixtures hold, measured for real
  await open("default")
  const load = (name, arg) =>
    page.evaluate(
      ([name, arg]) => {
        const { view } = window.__pager
        const { schema } = view.state
        const n = schema.nodes
        const t = (s, ...marks) => schema.text(s, marks)
        const words = (count, tag = "") => Array.from({ length: count }, (_, i) => ["lorem", "ipsum", "dolor", "sit", "amet,", "consectetur", "adipiscing", "elit", "sed", "do"][i % 10] + (i % 17 === 0 ? tag : "")).join(" ")
        const p = (attrs, ...content) => n.paragraph.create(attrs, content.filter((c) => c !== "").map((c) => (typeof c === "string" ? t(c) : c)))
        const li = (...blocks) => n.listItem.create(null, blocks)
        const liFont = (attrs, ...blocks) => n.listItem.create(attrs, blocks)
        const ol = (start, ...items) => n.orderedList.create({ start }, items)
        const ul = (...items) => n.bulletList.create(null, items)
        const cell = (content, attrs = null, type = n.tableCell) => type.create(attrs, typeof content === "string" ? p(null, content) : content)
        const row = (...cells) => n.tableRow.create(null, cells)
        const table = (attrs, ...rows) => n.table.create(attrs, rows)
        const cite = (text) => n.citation.create({ text })
        const variable = (name) => n.templateVariable.create({ name })
        const br = () => n.hard_break.create()
        const strong = schema.marks.strong.create()
        const em = schema.marks.em.create()
        const big = schema.marks.fontSize.create({ size: 22 })
        const under = schema.marks.underline.create()
        const mark = schema.marks.highlight.create()
        const red = schema.marks.textColor.create({ color: "#c5221f" })
        const rows = (count, label, cols = 2) => Array.from({ length: count }, (_, i) => row(...Array.from({ length: cols }, (_, c) => cell(c === 0 ? `${label} ${i + 1}` : words(14 + (i % 5) * 6, String(i))))))
        let blocks = []
        if (name === "lists") {
          // Five lists deep, ordered lists starting past 1, paragraphs long enough to split at every depth on A4 (160 words at depth 1), tables at depths 1, 3 and 5.
          const item = (d, i) => p(null, `Level ${d} item ${i}: ${words((d === 1 ? 160 : 40) + d * 9 + i * 7, `-${d}.${i}`)}`)
          const deep = (d, i) =>
            d === 5
              ? ul(li(item(5, i)), li(item(5, i + 1), table(null, ...rows(6, `deep ${i}`))), li(item(5, i + 2), p(null, `A second paragraph in the item: ${words(60)}`)))
              : (d % 2 ? ol : (_s, ...x) => ul(...x))(3 + d + i, li(item(d, i), deep(d + 1, i)), li(item(d, i + 1), ...(d === 3 ? [table({ align: "center" }, ...rows(9, `mid ${i}`))] : [])), liFont(d === 2 ? { fontSize: 20, fontFamily: '"Courier New", Courier, monospace' } : null, item(d, i + 2)))
          blocks = [n.heading.create({ level: 2 }, t("Lists five deep")), ...Array.from({ length: 4 }, (_, i) => deep(1, i)), ol(41, li(p(null, "forty-one"), table(null, ...rows(30, "long"))), li(p(null, "forty-two")))]
        }
        if (name === "aligned") {
          // One paragraph taller than two pages, so it is cut more than once; hard breaks, marks and atoms all through it.
          const [align, lineHeight, spaceBefore, spaceAfter] = arg
          const parts = []
          for (let i = 0; i < 60; i++) {
            parts.push(t(words(30 + (i % 7) * 5, String(i)) + " "))
            if (i % 5 === 1) parts.push(t("bold and larger words here ", strong, big), t("italic underlined ", em, under), t("highlighted red ", mark, red))
            if (i % 6 === 2) parts.push(cite(`State of Example v. A Very Long Party Name and Others, (20${10 + (i % 9)}) ${i} SCC ${100 + i}, at paragraphs ${i} to ${i + 14}, per the majority`), t(" "))
            if (i % 4 === 3) parts.push(variable(`party_${i}`), t(" "))
            if (i % 9 === 4) parts.push(br())
            if (i % 20 === 10) parts.push(br(), br())
          }
          blocks = [n.heading.create({ level: 1 }, t(`Aligned ${align}`)), p(null, words(50)), n.paragraph.create({ align, lineHeight, spaceBefore, spaceAfter }, parts), p({ align }, words(90)), n.heading.create({ level: 3, align }, t("A heading after")), p(null, words(20))]
        }
        if (name === "atoms") {
          // Citations longer than a line and template variables, packed so breaks fall among their wrapped lines.
          for (let i = 0; i < 70; i++) {
            const long = `Commissioner of Income Tax, Central Circle ${i}, New Delhi v. The Example Manufacturing and Trading Company Private Limited and Another, (20${10 + (i % 10)}) ${3 + i} SCC ${200 + i * 3}, paragraphs ${i}–${i + 20}, affirmed on appeal`
            blocks.push(p({ align: i % 3 === 0 ? "justify" : "left" }, `See ${words(5 + (i % 6) * 3)} `, cite(long), ` and ${words(3)} `, variable(`court_name_${i}`), " then ", cite(`Short v. Cite (${i})`), " ", variable("x"), ` ${words(i % 4 ? 12 : 2)}`))
          }
          blocks.push(ul(li(p(null, cite("In a list: A v. B, (2020) 1 SCC 1, a citation long enough to wrap onto the following line of its item for certain"), " ", variable("in_list")))))
          blocks.push(table(null, row(cell([p(null, cite("In a cell: A v. B, (2020) 1 SCC 1, long enough to wrap in a narrow table cell"))]), cell([p(null, variable("in_cell"), " after")]))))
        }
        if (name === "breaks") {
          // Explicit breaks (two in a row leave a blank page), empty paragraphs, a paragraph ending in a hard break, rules.
          const pb = () => n.pageBreak.create()
          blocks = [p(null, words(30)), p(null), p(null, "ends with a hard break", br()), p(null, br()), pb(), n.heading.create({ level: 1 }, t("A heading that opens a page")), p(null, words(700)), pb(), pb(), p({ spaceBefore: 24 }, "after a blank page"), n.horizontal_rule.create(), n.paragraph.create({ align: "justify" }, Array.from({ length: 70 }, (_, i) => [t(`Line ${i} ends in a hard break${i % 9 ? "" : " and is long enough, with these extra words, to wrap onto a second line first"}`), br()]).flat()), ...Array.from({ length: 45 }, (_, i) => (i % 9 === 8 ? n.horizontal_rule.create() : p({ spaceBefore: 12, spaceAfter: 12 }, i % 7 === 3 ? "" : `Spaced ${i} ${words(8)}`))), p(null), pb()]
        }
        if (name === "tables") {
          // Sized columns, header rows, alignment, a block merged across rows and columns, overlapping merges; in the column and three lists deep.
          const head = (...labels) => row(...labels.map((s) => cell(s, null, n.tableHeader)))
          const sized = (align) => table({ align }, row(cell("no.", { colwidth: [60] }, n.tableHeader), cell("what", { colwidth: [220] }, n.tableHeader), cell("note", { colwidth: [140] }, n.tableHeader)), ...Array.from({ length: 16 }, (_, i) => row(cell(String(i + 1), { colwidth: [60] }), cell(words(8 + (i % 4) * 5), { colwidth: [220] }), cell(i % 3 ? "ok" : words(9), { colwidth: [140] }))))
          const merged = () =>
            table(
              null,
              head("a", "b", "c"),
              ...Array.from({ length: 8 }, (_, i) => [
                row(cell(`group ${i} ${words(10)}`, { rowspan: 3 }), cell(words(12)), cell(words(6))),
                row(cell(`wide ${words(16)}`, { colspan: 2 })),
                row(cell(words(9)), cell(words(20))),
                row(cell(`overlap ${i}`, { rowspan: 2 }), cell("x"), cell(words(30), { rowspan: 3 })),
                row(cell(words(7))),
                row(cell(`tail ${i}`, { colspan: 2 })),
              ]).flat()
            )
          blocks = [p(null, words(40)), sized("left"), sized("center"), sized("right"), merged(), ol(5, li(p(null, "holds tables"), ul(li(p(null, "two deep"), ol(1, li(p(null, "three deep"), sized("right"), merged(), p(null, "after the tables")))))))]
        }
        if (name === "full") {
          // Lines of 24px under a first one pushed down so that page 1 ends on the sheet's last pixel when top and bottom margins are 0.
          const [first, lines] = arg
          blocks = [p({ spaceBefore: first, spaceAfter: 0 }, "first"), ...Array.from({ length: lines }, (_, i) => p({ spaceBefore: 0, spaceAfter: 0 }, `line ${i}`))]
        }
        if (name === "oversized") {
          // Atomic units taller than a page: one row, and a group of merged rows; the editor gives each a page to itself and lets it run past.
          const tall = (label) => cell([p(null, `${label}: ${words(900)}`)])
          blocks = [p(null, words(60)), table(null, row(cell("before"), cell("a short row")), row(cell("tall"), tall("a row taller than a page")), row(cell("after"), cell("a short row"))), p(null, words(60)), table(null, row(cell(`merged ${words(1000)}`, { rowspan: 2 }), cell("one")), row(cell("two")), row(cell("last"), cell("row"))), p(null, "the end")]
        }
        view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, blocks))
      },
      [name, arg]
    )
  const built = async (title, name, arg) => {
    let result = null
    await section(`built: ${title}`, async () => {
      await load(name, arg)
      await settle()
      for (const preset of ["normal", "narrow", "moderate", "wide"]) {
        await page.select(".margins-select", preset)
        await settle()
        const r = await checkPrint(`${title}, ${preset}`)
        if (preset === "normal") result = r
      }
      await page.select(".margins-select", "normal")
    })
    return result
  }
  /** What the layout must hold for the document to test what it was built for. */
  const holds = (label, test, arg) => page.evaluate(test, arg).then((v) => ok(v === true || v?.ok === true, `built: ${label}`, JSON.stringify(v)))

  await built("lists five deep", "lists")
  await page.select(".margins-select", "normal")
  await settle()
  await holds("paragraphs split at list depths 1 to 5, and breaks between rows at depths 1, 3 and 5", () => {
    const { view, layout } = window.__pager
    const depths = new Set()
    const rowDepths = new Set()
    for (const b of layout.breaks) {
      const $b = view.state.doc.resolve(b.pos)
      let lists = 0
      for (let d = 1; d <= $b.depth; d++) if (/List$/.test($b.node(d).type.name)) lists++
      if ($b.parent.type.name === "paragraph") depths.add(lists)
      if ($b.parent.type.name === "table") rowDepths.add(lists)
    }
    return { ok: [1, 2, 3, 4, 5].every((d) => depths.has(d)) && [1, 3, 5].every((d) => rowDepths.has(d)), depths: [...depths].sort(), rows: [...rowDepths].sort() }
  })
  for (const [align, lineHeight, before, after] of [["left", null, null, null], ["center", 1, 24, 0], ["right", 1.15, 0, 24], ["justify", 2, 12, 12], ["justify", null, null, null]]) {
    await built(`a ${align} paragraph taller than two pages, line height ${lineHeight ?? "default"}`, "aligned", [align, lineHeight, before, after])
    await holds(`the ${align} paragraph is cut at least twice`, () => {
      const { view, layout } = window.__pager
      return layout.breaks.filter((b) => view.state.doc.resolve(b.pos).parent.type.name === "paragraph").length >= 2
    })
  }
  await built("long citations and template variables", "atoms")
  await built("explicit breaks, a blank page, empty paragraphs and rules", "breaks")
  await page.select(".margins-select", "normal")
  await settle()
  await holds("a justified paragraph is cut right after a hard break, and a sheet holds only a page-break marker", () => {
    const { view, layout } = window.__pager
    const { doc } = view.state
    const afterBreak = layout.breaks.some((b) => doc.resolve(b.pos).nodeBefore?.type.name === "hard_break")
    const bounds = [0, ...layout.breaks.map((b) => b.pos), doc.content.size]
    const blank = bounds.some((from, k) => k + 1 < bounds.length && doc.textBetween(from, bounds[k + 1]) === "" && bounds[k + 1] - from === 1)
    const around = layout.breaks.map((b) => `${doc.resolve(b.pos).nodeBefore?.type.name ?? "-"}|${doc.resolve(b.pos).nodeAfter?.type.name ?? "-"}|${doc.resolve(b.pos).parent.type.name}`)
    return { ok: afterBreak && blank, afterBreak, blank, around }
  })
  await built("sized, aligned and merged tables, in the column and three lists deep", "tables")
  const over = await built("a row and a merged group taller than a page", "oversized")

  // ---- A4 is 1122.52px of paper under a 1123px sheet: a sheet filled to its last pixel must still print on one page
  for (const [title, numbers, band] of [["no numbers", NUMBERS_OFF, 0], ["a footer band", { show: true, showCount: true, showOnFirstPage: true, position: "BOTTOM", alignment: "CENTER" }, 30], ["a header band", { show: true, showCount: false, showOnFirstPage: true, position: "TOP", alignment: "LEFT" }, 30]]) {
    await section(`built: a sheet filled to its last pixel, no top or bottom margin, ${title}`, async () => {
      const contentH = 1123 - band
      const lines = Math.floor(contentH / 24) - 1
      await load("full", [contentH - (lines + 1) * 24, lines + 100])
      await setAttr("margins", NUMBER_MARGINS["no top or bottom"])
      await setAttr("pageNumber", numbers)
      await settle()
      const r = await checkPrint(`full sheet, ${title}`)
      ok(r.m.geometry.contentH === contentH && r.m.fills[0] === contentH && r.m.sheets.length > 2, `built: page 1 of ${r.m.sheets.length} is filled to exactly ${contentH}px`, JSON.stringify(r.m.fills))
      ok(r.printed.pages === r.m.sheets.length, `built: full sheet, ${title}: one PDF page per sheet`, `${r.printed.pages} pages, ${r.m.sheets.length} sheets`)
    })
  }
  await setAttr("pageNumber", NUMBERS_OFF)
  await setAttr("margins", NUMBER_MARGINS.normal)
  console.log(`  · oversized: editor fills ${over.m.fills.map((f) => Math.round(f)).join(", ")} of ${over.m.geometry.contentH}; ${over.m.sheets.length} sheets, PDF ${over.printed.pages} pages`)
} finally {
  await browser.close()
  try {
    process.kill(-server.pid, "SIGTERM")
  } catch {}
}
console.log(failures === 0 ? `\nPRINT PASS (${passes} checks)` : `\nPRINT FAIL (${failures} of ${passes + failures} checks)`)
process.exit(failures === 0 ? 0 : 1)
