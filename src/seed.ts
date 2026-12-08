/**
 * Seed documents, 4+ pages each: headings, a rule, marks, a justified
 * paragraph and an explicit page break. The words come from
 * src/seed-text/<lang>.json, every language in the same shape.
 */
import { schema } from "./schema"
import type { Node, Mark } from "prosemirror-model"
import en from "./seed-text/en.json"
import hi from "./seed-text/hi.json"
import ml from "./seed-text/ml.json"
import kn from "./seed-text/kn.json"
import { splitKrutiRuns } from "./kruti"
import { FONTS } from "./fonts"
import type { FontKey } from "./fonts"

const m = {
  strong: () => schema.marks.strong.create(),
  em: () => schema.marks.em.create(),
  size: (px: number) => schema.marks.fontSize.create({ size: px }),
}

// How text() writes words: re-encoded Hindi is split into Kruti Dev and Latin
// runs, and a run not in the base font gets a fontFamily mark.
let base: FontKey = "georgia"
let kruti = false

function text(str: string, marks: Mark[] = []): Node[] {
  if (!kruti) return [schema.text(str, marks)]
  return splitKrutiRuns(str).map((r) => {
    const font: FontKey = r.kruti ? "kruti" : "georgia"
    const runMarks = font === base ? marks : schema.marks.fontFamily.create({ family: FONTS[font].family }).addToSet(marks)
    return schema.text(r.text, runMarks)
  })
}

function heading(level: 1 | 2 | 3, str: string) {
  return schema.nodes.heading.create({ level }, text(str))
}

function para(...inlines: (string | Node[])[]) {
  return schema.nodes.paragraph.create(null, inlines.flatMap((i) => (typeof i === "string" ? text(i) : i)))
}

const item = (...blocks: Node[]) => schema.nodes.listItem.create(null, blocks)
const ul = (items: Node[]) => schema.nodes.bulletList.create(null, items)
const ol = (items: Node[], start = 1) => schema.nodes.orderedList.create({ start }, items)

/** Marked runs are fixed slots: intro = [text, strong, text, em, text], tryIt = [text, strong, text, strong, text], fontSize = [text, 20px, text]. */
export interface SeedText {
  title: string
  intro: [string, string, string, string, string]
  tryIt: [string, string, string, string, string]
  fontSize: [string, string, string]
  justified: string
  sections: Array<{ title: string; paras: string[] }>
  afterBreak: { title: string; paras: string[]; subtitle: string; subParas: string[] }
}

/** `kruti` re-encodes the Hindi for Kruti Dev. */
export const LANGUAGES: Record<string, { label: string; text: SeedText; font: FontKey; kruti?: boolean }> = {
  en: { label: "English", text: en as SeedText, font: "georgia" },
  hi: { label: "हिन्दी (Kruti Dev)", text: hi as SeedText, font: "kruti", kruti: true },
  "hi-unicode": { label: "हिन्दी (Unicode)", text: hi as SeedText, font: "georgia" },
  mixed: { label: "English + Kruti Dev", text: en as SeedText, font: "georgia", kruti: true },
  ml: { label: "മലയാളം (Gayathri)", text: ml as SeedText, font: "gayathri" },
  kn: { label: "ಕನ್ನಡ", text: kn as SeedText, font: "georgia" },
  table: { label: "English + tables", text: en as SeedText, font: "georgia" },
  list: { label: "English + lists", text: en as SeedText, font: "georgia" },
  nested: { label: "Tables in lists", text: en as SeedText, font: "georgia" },
  format: { label: "Formatting", text: en as SeedText, font: "georgia" },
  merged: { label: "Merged cells", text: en as SeedText, font: "georgia" },
}
export type Language = keyof typeof LANGUAGES

export function buildSeedDoc(lang: Language = "en"): Node {
  const { font } = LANGUAGES[lang]
  base = font
  kruti = LANGUAGES[lang].kruti ?? false
  if (lang === "mixed") return buildMixedDoc()
  if (lang === "table") return buildTableDoc()
  if (lang === "list") return buildListDoc()
  if (lang === "nested") return buildNestedDoc()
  if (lang === "format") return buildFormatDoc()
  if (lang === "merged") return buildMergedDoc()
  const t = LANGUAGES[lang].text
  const children: Node[] = []

  children.push(
    heading(1, t.title),
    para(text(t.intro[0]), text(t.intro[1], [m.strong()]), text(t.intro[2]), text(t.intro[3], [m.em()]), text(t.intro[4])),
    para(text(t.tryIt[0]), text(t.tryIt[1], [m.strong()]), text(t.tryIt[2]), text(t.tryIt[3], [m.strong()]), text(t.tryIt[4])),
    para(text(t.fontSize[0]), text(t.fontSize[1], [m.size(20)]), text(t.fontSize[2])),
    schema.nodes.paragraph.create({ align: "justify" }, text(t.justified)),
    schema.nodes.horizontal_rule.create()
  )
  if (lang === "hi") {
    const [a, b, c] = t.sections
    children.push(
      ol([
        item(para(a.paras[0]), ul([item(para(a.paras[1]), ol([item(para(b.paras[0])), item(para(b.paras[1]))])), item(para(a.paras[2]))])),
        item(para(c.paras[0]), para(c.paras[1])),
        item(para(b.paras[2]), ul([item(para(c.paras[2]))])),
      ])
    )
  }

  for (const section of t.sections) {
    children.push(heading(2, section.title))
    for (const p of section.paras) children.push(para(p))
  }

  children.push(
    schema.nodes.pageBreak.create(),
    heading(2, t.afterBreak.title),
    ...t.afterBreak.paras.map((p) => para(p)),
    heading(3, t.afterBreak.subtitle),
    ...t.afterBreak.subParas.map((p) => para(p))
  )

  return schema.nodes.doc.create({ font }, children)
}

/** Each English paragraph followed by its Hindi counterpart in Kruti Dev; headings carry both, so lines mix the fonts. */
function buildMixedDoc(): Node {
  const e = en as SeedText
  const h = hi as SeedText
  const plain = (str: string, marks: Mark[] = []) => [schema.text(str, marks)]
  const both = (level: 1 | 2 | 3, a: string, b: string) =>
    schema.nodes.heading.create({ level }, [...plain(a + " · "), ...text(b)])
  const children: Node[] = [
    both(1, e.title, h.title),
    para(plain(e.intro[0]), plain(e.intro[1], [m.strong()]), plain(e.intro[2]), plain(e.intro[3], [m.em()]), plain(e.intro[4])),
    para(text(h.intro[0]), text(h.intro[1], [m.strong()]), text(h.intro[2]), text(h.intro[3], [m.em()]), text(h.intro[4])),
    para(plain(e.fontSize[0]), text(h.fontSize[1], [m.size(20)]), plain(e.fontSize[2])),
    schema.nodes.paragraph.create({ align: "justify" }, [...plain(e.justified + " "), ...text(h.justified)]),
    schema.nodes.horizontal_rule.create(),
  ]
  e.sections.forEach((section, i) => {
    children.push(both(2, section.title, h.sections[i].title))
    section.paras.forEach((p, j) => {
      children.push(para(plain(p)))
      if (h.sections[i].paras[j]) children.push(para(text(h.sections[i].paras[j])))
    })
  })
  return schema.nodes.doc.create({ font: "georgia" }, children)
}

/** A small table, a long one that breaks across pages (uneven cells, Kruti Dev, Unicode Hindi, a colspan), and one with resized columns. */
function buildTableDoc(): Node {
  const e = en as SeedText
  const h = hi as SeedText
  const kruti = (str: string) =>
    splitKrutiRuns(str).map((r) =>
      schema.text(r.text, r.kruti ? [schema.marks.fontFamily.create({ family: FONTS.kruti.family })] : [])
    )
  const cell = (content: string | Node[], attrs: Record<string, unknown> | null = null, header = false) =>
    (header ? schema.nodes.tableHeader : schema.nodes.tableCell).create(
      attrs,
      schema.nodes.paragraph.create(null, typeof content === "string" ? schema.text(content) : content)
    )
  const row = (...cells: Node[]) => schema.nodes.tableRow.create(null, cells)
  const head = (...titles: string[]) => row(...titles.map((t) => cell(t, null, true)))
  const table = (...rows: Node[]) => schema.nodes.table.create(null, rows)

  const paras = e.sections.flatMap((s) => s.paras)
  const hiParas = h.sections.flatMap((s) => s.paras)
  const small = table(
    head("Step", "What it reads", "What it writes"),
    row(cell("Measure"), cell("Pretext line boxes"), cell("Heights and split candidates")),
    row(cell("Solve"), cell("Heights"), cell("Break positions")),
    row(cell("Decorate"), cell("Breaks"), cell("One pooled widget per break"))
  )
  const long = table(
    head("#", "Matter", "Notes"),
    ...Array.from({ length: 24 }, (_, i) => {
      const n = cell(String(i + 1))
      if (i === 5) return row(n, cell(kruti(h.sections[0].title)), cell(kruti(hiParas[0].slice(0, 160))))
      if (i === 9) return row(n, cell("हिन्दी (Unicode)"), cell(hiParas[1].slice(0, 140)))
      if (i === 13) return row(n, cell(paras[i % paras.length].slice(0, 120), { colspan: 2 }))
      const words = paras[i % paras.length].split(" ")
      return row(n, cell(words.slice(0, 2 + (i % 4)).join(" ")), cell(words.slice(0, 6 + ((i * 7) % 40)).join(" ")))
    })
  )
  const resized = table(
    row(cell("Column", { colwidth: [120] }, true), cell("Width", null, true), cell("Note", { colwidth: [200] }, true)),
    row(cell("First", { colwidth: [120] }), cell("Shares the rest"), cell(paras[0].slice(0, 90), { colwidth: [200] })),
    row(cell("Last", { colwidth: [120] }), cell(paras[1].slice(0, 160)), cell("Fixed at 200px", { colwidth: [200] }))
  )

  const children: Node[] = []
  buildSeedDoc("en").forEach((node) => {
    children.push(node)
    if (node.type.name !== "heading" || node.attrs.level !== 2) return
    if (node.textContent === e.sections[0].title) children.push(small)
    if (node.textContent === e.sections[1].title) children.push(long)
    if (node.textContent === e.sections[3].title) children.push(resized)
  })
  return schema.nodes.doc.create({ font: "georgia" }, children)
}

/** Lists four levels deep, alternating kinds, items of several paragraphs, an empty item, and a list starting at 5. */
function buildListDoc(): Node {
  const e = en as SeedText
  const paras = [...e.sections.flatMap((s) => s.paras), ...e.afterBreak.paras, ...e.afterBreak.subParas]
  let k = 0
  const next = () => para(paras[k++ % paras.length])
  const deep = (level: number): Node => {
    const wrap = level % 2 ? ul : ol
    if (level === 4) return wrap([item(next(), next()), item(next())])
    return wrap([item(next(), deep(level + 1)), item(next()), item(next(), deep(level + 1))])
  }
  const children: Node[] = [heading(1, e.title), para(e.intro.join("")), schema.nodes.paragraph.create({ align: "justify" }, text(e.justified))]
  e.sections.forEach((section, i) => {
    children.push(heading(2, section.title), next())
    if (i === 0) children.push(ol([item(next(), deep(2)), item(next(), next()), item(para()), item(next(), deep(3))]))
    else if (i === 1) children.push(ul([item(next(), deep(2)), item(next())]))
    else if (i === 2) children.push(next(), ol([item(next()), item(next(), deep(3))], 5))
    else children.push(ol([item(next(), deep(2))]))
  })
  return schema.nodes.doc.create({ font: "georgia" }, children)
}

/** Tables inside list items, up to three lists deep. */
function buildNestedDoc(): Node {
  const e = en as SeedText
  const paras = [...e.sections.flatMap((s) => s.paras), ...e.afterBreak.paras, ...e.afterBreak.subParas]
  let k = 0
  const next = (words = 0) => {
    const p = paras[k++ % paras.length]
    return para(words ? p.split(" ").slice(0, words).join(" ") : p)
  }
  const cell = (...blocks: Node[]) => schema.nodes.tableCell.create(null, blocks)
  const th = (str: string) => schema.nodes.tableHeader.create(null, para(str))
  const row = (...cells: Node[]) => schema.nodes.tableRow.create(null, cells)
  const table = (...rows: Node[]) => schema.nodes.table.create(null, rows)
  const small = (n: number) =>
    table(row(th("Item"), th("Detail")), ...Array.from({ length: n }, (_, i) => row(cell(next(2)), cell(next(6 + ((i * 5) % 20))))))

  const listOfTables = (level: number): Node =>
    (level % 2 ? ul : ol)([
      item(next(), small(3), next(30)),
      item(next(), ...(level < 2 ? [listOfTables(level + 1)] : [small(2)])),
      item(next(20), small(4)),
    ])

  const children: Node[] = [heading(1, e.title), para(e.intro.join("")), schema.nodes.paragraph.create({ align: "justify" }, text(e.justified))]
  e.sections.forEach((section, i) => {
    children.push(heading(2, section.title), next())
    if (i === 0) children.push(listOfTables(0))
    else if (i === 1) children.push(ol([item(next(), small(6)), item(next(20), small(2))]))
    else children.push(next())
  })
  children.push(schema.nodes.pageBreak.create(), heading(2, e.afterBreak.title), para(e.afterBreak.paras[0]))
  return schema.nodes.doc.create({ font: "georgia" }, children)
}

/** Line heights, block spacing, underline, highlight and colour, citations, template variables, aligned tables and list items in their own font. */
export function buildFormatDoc(): Node {
  const e = en as SeedText
  const paras = [...e.sections.flatMap((s) => s.paras), ...e.afterBreak.paras, ...e.afterBreak.subParas]
  let k = 0
  const words = (n = 0) => {
    const p = paras[k++ % paras.length]
    return n ? p.split(" ").slice(0, n).join(" ") : p
  }
  const { underline, highlight, textColor } = schema.marks
  const p = (attrs: Record<string, unknown> | null, ...inlines: (string | Node)[]) =>
    schema.nodes.paragraph.create(attrs, inlines.map((i) => (typeof i === "string" ? schema.text(i) : i)))
  const cite = (str: string, marks: Mark[] = []) => schema.nodes.citation.create({ text: str }, null, marks)
  const variable = (name: string, marks: Mark[] = []) => schema.nodes.templateVariable.create({ name }, null, marks)
  const marked = (n: number, ...marks: Mark[]) => schema.text(words(n), marks)
  const cell = (colwidth: number | null, ...blocks: Node[]) => schema.nodes.tableCell.create(colwidth ? { colwidth: [colwidth] } : null, blocks)
  const row = (...cells: Node[]) => schema.nodes.tableRow.create(null, cells)
  const narrow = (align: string) =>
    schema.nodes.table.create(
      { align },
      [0, 1, 2].map(() => row(cell(140, p(null, words(3))), cell(180, p({ lineHeight: 2 }, words(9)))))
    )
  const cited = (attrs: Record<string, unknown> | null = null) =>
    p(
      attrs,
      words(18) + " ",
      cite("State of Example v. A. Person and Others, (2020) 4 SCC 123"),
      " " + words(22) + " ",
      variable("case_number"),
      " " + words(12) + " ",
      cite("Example Corporation Ltd. v. Union of Example, AIR 2019 SC 4567", [m.strong()]),
      ", " + words(20) + " ",
      variable("petitioner_name", [m.size(20)]),
      " " + words(25)
    )

  const children: Node[] = [heading(1, e.title), p(null, e.intro.join(""))]
  for (const lineHeight of [1, 1.15, 2]) children.push(p({ lineHeight }, words()), p({ lineHeight, align: "justify" }, words()))
  children.push(
    schema.nodes.heading.create({ level: 2, lineHeight: 2, spaceBefore: 30, spaceAfter: 20 }, text(e.sections[0].title)),
    p({ spaceBefore: 24, spaceAfter: 0 }, words()),
    p({ spaceBefore: 0, spaceAfter: 30, lineHeight: 1.15 }, words()),
    p(null, marked(12, underline.create()), " ", marked(14, highlight.create()), " ", marked(10, textColor.create({ color: "#c5221f" })), " ", marked(16, underline.create(), highlight.create({ color: "#b5f5c8" }), m.strong()), " " + words()),
    cited(),
    cited({ lineHeight: 2, align: "justify" }),
    narrow("left"),
    narrow("center"),
    narrow("right")
  )
  e.sections.slice(1).forEach((section, i) => {
    children.push(heading(2, section.title), cited(i % 2 ? { lineHeight: 1.15 } : null))
    children.push(ol([item(cited({ spaceAfter: 18 }), ul([item(p({ lineHeight: 2 }, words())), item(cited())])), item(p({ spaceBefore: 12 }, words()), narrow("center"))]))
    children.push(p({ lineHeight: i % 2 ? 1 : 2, spaceBefore: 6 * i }, words()), p(null, words()))
  })
  const fontItem = (attrs: Record<string, unknown>, ...blocks: Node[]) => schema.nodes.listItem.create(attrs, blocks)
  const mono = '"Courier New", Courier, monospace'
  const sans = "Arial, Helvetica, sans-serif"
  // An item's font reaches its paragraphs, the items nested in it and a table's cells; a heading keeps its own size.
  children.push(
    ul([
      fontItem({ fontSize: 24 }, p(null, words(30)), ol([item(p(null, words(24))), fontItem({ fontSize: 12, fontFamily: sans }, p(null, words(40)))])),
      fontItem({ fontSize: 13, fontFamily: mono }, p(null, marked(8, m.size(20)), " " + words(20) + " ", marked(6, schema.marks.fontFamily.create({ family: FONTS.georgia.family }), m.strong())), cited()),
      fontItem({ fontFamily: sans }, p({ lineHeight: 2 }, words(26)), schema.nodes.heading.create({ level: 3 }, text(words(12))), narrow("left")),
      fontItem({ fontSize: 20 }, p(null, words(3)), narrow("right")),
    ])
  )
  // Citations are plain inline text: they wrap like the words around them, and are one position, so no page starts inside one.
  const longCite = "In re: The Consolidated Appeals of the Example Municipal Corporation, the Example Development Authority and Others v. The Residents' Welfare Association of Example Nagar and Others, Civil Appeal Nos. 1234-1240 of 2019, (2021) 7 SCC 456"
  children.push(
    heading(2, "Citations"),
    p(null, words(14) + " ", cite(longCite), " " + words(16)),
    p({ lineHeight: 2 }, words(5) + " ", cite("A. Person v. State of Example, (2018) 2 SCC 99", [m.strong(), m.size(22)]), " " + words(30)),
    p(null, cite(longCite, [m.strong(), m.size(22)]), " " + words(12)),
    ul([
      item(p(null, words(8) + " ", cite(longCite), " " + words(8))),
      item(p({ lineHeight: 2 }, cite(longCite, [m.em()]), " " + words(6))),
      item(
        p(null, words(4)),
        schema.nodes.table.create(null, [
          row(cell(140, p(null, cite("A v. B, (2020) 1 SCC 1"))), cell(180, p(null, words(3) + " ", cite(longCite))), cell(null, p({ lineHeight: 2 }, words(6) + " ", cite("C v. D, AIR 2001 SC 12", [m.strong(), m.size(22)]), " " + words(8)))),
        ])
      ),
    ]),
    p(null, words())
  )
  // After a reload a citation has no marks: its font is the one kept on the node. A size or family there beats
  // the marks around it, bold and italic add to them, and the shown text is the selected citation when there is one.
  const own = (str: string, attrs: Record<string, unknown>, marks: Mark[] = []) => schema.nodes.citation.create({ text: str, ...attrs }, null, marks)
  children.push(
    heading(2, "Citations in their own font"),
    p(null, words(14) + " ", own(longCite, { fontSize: 22, fontFamily: mono }), " " + words(16)),
    p({ lineHeight: 2 }, words(5) + " ", own("A. Person v. State of Example, (2018) 2 SCC 99", { fontSize: 24, bold: true, italic: true }), " " + words(30)),
    p(null, words(6) + " ", own(longCite, { fontSize: 12, fontFamily: sans }, [m.strong(), m.size(22)]), " " + words(12)),
    p(null, words(6) + " ", own("short", { fontFamily: sans, selectedCitation: longCite }, [m.em()]), " " + words(12)),
    p(null, marked(8, m.size(20)), " ", own(longCite, { bold: true }), " " + words(9)),
    ul([
      fontItem({ fontSize: 13, fontFamily: mono }, p(null, words(8) + " ", own(longCite, { fontSize: 20, fontFamily: FONTS.georgia.family }), " " + words(8))),
      item(
        p(null, words(4)),
        schema.nodes.table.create(null, [
          row(cell(140, p(null, own("A v. B, (2020) 1 SCC 1", { fontSize: 18, bold: true }))), cell(null, p({ lineHeight: 2 }, words(6) + " ", own(longCite, { fontSize: 11, fontFamily: mono, italic: true }), " " + words(8)))),
        ])
      ),
    ]),
    p(null, words())
  )
  return schema.nodes.doc.create({ font: "georgia" }, children)
}

/** Tables with merged cells: across rows, across columns, both at once, nested and overlapping spans, a merged cell taller than its rows, and one in a list. */
export function buildMergedDoc(): Node {
  const e = en as SeedText
  const { table, tableRow, tableCell, paragraph, heading, orderedList, listItem } = schema.nodes
  const all = e.sections.flatMap((s) => s.paras).join(" ").split(" ")
  let at = 0
  const words = (n: number) => {
    at = (at + 7) % (all.length - n)
    return all.slice(at, at + n).join(" ")
  }
  const p = (s: string) => paragraph.create(null, text(s))
  const cell = (n: number, attrs: Record<string, unknown> | null = null) => tableCell.create(attrs, p(words(n)))
  const row = (...cells: Node[]) => tableRow.create(null, cells)
  const plain = (n: number) => Array.from({ length: n }, (_, i) => row(cell(2), cell(6 + (i % 5) * 4), cell(10)))

  // Rows joined in threes by the first column, between runs of plain rows.
  const matters = table.create(null, [
    ...plain(2),
    ...Array.from({ length: 8 }, (_, i) => [
      row(cell(3, { rowspan: 3 }), cell(8 + i * 3), cell(12)),
      row(cell(14), cell(5)),
      row(cell(6), cell(18 + i * 2)),
      ...plain(1),
    ]).flat(),
  ])
  const across = table.create(null, [row(cell(4), cell(4), cell(4)), row(cell(30, { colspan: 2 }), cell(8)), row(cell(40, { colspan: 3 })), row(cell(5), cell(22, { colspan: 2 }))])
  const block = table.create(null, [
    row(cell(60, { rowspan: 2, colspan: 2 }), cell(4)),
    row(cell(4)),
    row(cell(6), cell(6), cell(6)),
  ])
  // The merged cell is the tallest thing in its rows, so it stretches them.
  const tall = table.create(null, [row(cell(120, { rowspan: 3 }), cell(2), cell(2)), row(cell(2), cell(2)), row(cell(2), cell(2)), row(cell(4), cell(4), cell(4))])
  const nested = table.create(null, [
    row(cell(50, { rowspan: 4 }), cell(30, { rowspan: 2 }), cell(5)),
    row(cell(9)),
    row(cell(4), cell(4)),
    row(cell(12, { colspan: 2 })),
  ])
  // Two merged cells that each cover a row the other does not: one group of three rows.
  const overlapping = table.create(null, [
    row(cell(45, { rowspan: 2 }), cell(3), cell(3)),
    row(cell(60, { rowspan: 2 }), cell(3)),
    row(cell(3), cell(3)),
    row(cell(3), cell(3), cell(3)),
  ])
  const chain = table.create(null, [
    row(cell(40, { rowspan: 2 }), cell(3), cell(3)),
    row(cell(55, { rowspan: 2 }), cell(3)),
    row(cell(70, { rowspan: 2 }), cell(3)),
    row(cell(3), cell(3)),
  ])
  // Overlapping, with rows of clearly unequal heights.
  const uneven = table.create(null, [
    row(cell(70, { rowspan: 2 }), cell(3), cell(40)),
    row(cell(90, { rowspan: 2 }), cell(3)),
    row(cell(3), cell(25)),
    row(cell(3), cell(3), cell(3)),
  ])
  // The second row has no cell of its own.
  const hollow = table.create(null, [row(cell(30, { rowspan: 2 }), cell(50, { rowspan: 2 })), row(), row(cell(3), cell(3))])

  const children: Node[] = [heading.create({ level: 1 }, text(e.title)), p(e.intro.join(""))]
  const add = (title: string, ...nodes: Node[]) =>
    children.push(heading.create({ level: 2 }, text(title)), paragraph.create({ align: "justify" }, text(words(60))), ...nodes, p(words(90)))
  add("Rows joined by a merged cell", matters)
  add("Merged across columns", across)
  add("Merged across rows and columns", block)
  add("A merged cell taller than its rows", tall)
  add("One merged cell inside another", nested)
  add("Overlapping merged cells", overlapping, chain, uneven)
  add("A row with no cell of its own", hollow)
  add("In a list item", orderedList.create(null, [listItem.create(null, [p(words(20)), matters]), listItem.create(null, [p(words(30))])]))
  return schema.nodes.doc.create({ font: "georgia" }, children)
}
