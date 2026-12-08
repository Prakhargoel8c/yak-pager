/** A4 geometry and the page number's band: in the geometry, the solver, the pass and the plugin's state. Rendering is in tests/print-check.mjs. */
import { describe, it, expect } from "vitest"
import { EditorState } from "prosemirror-state"
import { schema } from "../src/schema"
import { DEFAULT_MARGINS, DEFAULT_PAGE_NUMBER, DESK_GAP, PAGE_NUMBER_BAND, SHEET_H, SHEET_W, geometryOf, pageGeometry, pageLabel, pageNumberOf } from "../src/layout"
import type { PageNumber } from "../src/layout"
import { paginationKey, paginationPlugin } from "../src/paginationPlugin"
import { runPass } from "../src/pass"
import { solve } from "../src/solver"

const on = (over: Partial<PageNumber> = {}): PageNumber => ({ show: true, showCount: false, showOnFirstPage: true, position: "BOTTOM", alignment: "CENTER", ...over })
const PRESETS = { normal: [1, 1, 1, 1], narrow: [0.5, 0.5, 0.5, 0.5], moderate: [1, 0.75, 1, 0.75], wide: [1, 2, 1, 2] }
const margins = ([top, right, bottom, left]: number[]) => ({ top, right, bottom, left })

describe("A4 geometry", () => {
  it("the sheet is A4 in whole px", () => {
    expect([SHEET_W, SHEET_H]).toEqual([794, 1123])
    expect([SHEET_W, SHEET_H]).toEqual([Math.round((210 / 25.4) * 96), Math.round((297 / 25.4) * 96)])
  })

  it("every margin preset leaves a whole-px column", () => {
    const columns = Object.fromEntries(Object.entries(PRESETS).map(([name, m]) => [name, pageGeometry(margins(m)).contentW]))
    expect(columns).toEqual({ normal: 602, narrow: 698, moderate: 650, wide: 410 })
  })

  it("at 1in margins the text area is 602 × 931 and pages are 1147 apart", () => {
    const g = pageGeometry(DEFAULT_MARGINS)
    expect([g.contentW, g.contentH, g.band, g.header, g.footer]).toEqual([602, 931, 216, 0, 0])
    expect(g.contentH + g.band).toBe(SHEET_H + DESK_GAP)
  })
})

describe("the page number's band", () => {
  const off = pageGeometry(DEFAULT_MARGINS)

  it("is 30px, off by default", () => {
    expect(PAGE_NUMBER_BAND).toBe(30)
    expect(DEFAULT_PAGE_NUMBER).toEqual({ show: false, showCount: false, showOnFirstPage: false, position: null, alignment: null })
    expect(pageGeometry(DEFAULT_MARGINS, DEFAULT_PAGE_NUMBER)).toEqual(off)
  })

  it("at the top is a header band out of the text area", () => {
    const g = pageGeometry(DEFAULT_MARGINS, on({ position: "TOP" }))
    expect([g.header, g.footer, g.contentH, g.band]).toEqual([30, 0, off.contentH - 30, off.band + 30])
    expect([g.top, g.bottom, g.contentW]).toEqual([off.top, off.bottom, off.contentW])
  })

  it("at the bottom is a footer band, never both", () => {
    const g = pageGeometry(DEFAULT_MARGINS, on({ position: "BOTTOM" }))
    expect([g.header, g.footer, g.contentH, g.band]).toEqual([0, 30, off.contentH - 30, off.band + 30])
  })

  it("is reserved whatever the label, alignment or first-page rule", () => {
    for (const showCount of [false, true]) for (const showOnFirstPage of [false, true]) for (const alignment of ["LEFT", "CENTER", "RIGHT", null] as const) {
      expect(pageGeometry(DEFAULT_MARGINS, on({ showCount, showOnFirstPage, alignment })).contentH).toBe(off.contentH - 30)
    }
  })

  it("is not reserved when numbers are off or have no position", () => {
    expect(pageGeometry(DEFAULT_MARGINS, on({ show: false })).contentH).toBe(off.contentH)
    expect(pageGeometry(DEFAULT_MARGINS, on({ position: null })).contentH).toBe(off.contentH)
  })

  it("leaves the sheet pitch alone at every margin preset, zero margins included", () => {
    for (const m of [...Object.values(PRESETS), [0, 1, 0, 1]]) for (const position of ["TOP", "BOTTOM"] as const) {
      const g = pageGeometry(margins(m), on({ position }))
      expect(g.contentH + g.band).toBe(SHEET_H + DESK_GAP)
      expect(g.top + g.header + g.contentH + g.footer + g.bottom).toBe(SHEET_H)
    }
    expect(pageGeometry(margins([0, 1, 0, 1]), on()).contentH).toBe(1093)
  })

  it("a malformed attr is the default", () => {
    for (const bad of [null, undefined, 3, {}, { ...on(), position: "LEFT" }, { ...on(), alignment: "TOP" }, { ...on(), show: "yes" }]) expect(pageNumberOf(bad)).toBe(DEFAULT_PAGE_NUMBER)
    const good = on({ position: "TOP", alignment: null })
    expect(pageNumberOf(good)).toBe(good)
  })

  it("is a doc attr the geometry is read from", () => {
    expect(schema.nodes.doc.create(null, [schema.nodes.paragraph.create()]).attrs.pageNumber).toEqual(DEFAULT_PAGE_NUMBER)
    expect(geometryOf({ margins: DEFAULT_MARGINS, pageNumber: on({ position: "TOP" }) }).header).toBe(30)
    expect(geometryOf({ margins: DEFAULT_MARGINS }).header).toBe(0)
  })
})

describe("the label", () => {
  it("is the page, or the page of the count", () => {
    expect(pageLabel(on(), 3, 12)).toBe("3")
    expect(pageLabel(on({ showCount: true }), 3, 12)).toBe("3 of 12")
    expect(pageLabel(on({ showCount: true }), 1, 1)).toBe("1 of 1")
  })

  it("is missing on page 1 unless asked for, and everywhere when off", () => {
    expect(pageLabel(on({ showOnFirstPage: false }), 1, 12)).toBe(null)
    expect(pageLabel(on({ showOnFirstPage: false }), 2, 12)).toBe("2")
    expect(pageLabel(on({ show: false }), 2, 12)).toBe(null)
    expect(pageLabel(on({ position: null }), 2, 12)).toBe(null)
    expect(pageLabel(DEFAULT_PAGE_NUMBER, 2, 12)).toBe(null)
  })
})

describe("solving with the band", () => {
  // Seven blocks of 310: three fit in 931 (930), two in 901.
  const blocks = Array.from({ length: 7 }, (_, i) => ({ pos: i * 10, height: 310 }))
  const run = (n: PageNumber) => {
    const g = pageGeometry(DEFAULT_MARGINS, n)
    return solve(blocks, g.contentH, [], g.band)
  }

  it("off: three blocks a page", () => {
    const r = run(DEFAULT_PAGE_NUMBER)
    expect(r.breaks).toEqual([{ pos: 30, remaining: 1 }, { pos: 60, remaining: 1 }])
    expect(r.fills).toEqual([930, 930, 310])
    expect(r.pageStarts).toEqual([0, 1147, 2294])
  })

  it("top or bottom: two blocks a page, the same breaks either way, pages still 1147 apart", () => {
    const top = run(on({ position: "TOP" }))
    expect(top.breaks).toEqual([{ pos: 20, remaining: 281 }, { pos: 40, remaining: 281 }, { pos: 60, remaining: 281 }])
    expect(top.fills).toEqual([620, 620, 620, 310])
    expect(top.pageStarts).toEqual([0, 1147, 2294, 3441])
    expect(run(on({ position: "BOTTOM" }))).toEqual(top)
    expect(run(on({ position: "BOTTOM", alignment: "RIGHT", showCount: true, showOnFirstPage: false }))).toEqual(top)
  })

  it("a block that fits the page only without the band moves to the next", () => {
    const tall = [{ pos: 0, height: 10 }, { pos: 10, height: 915 }]
    expect(solve(tall, pageGeometry(DEFAULT_MARGINS).contentH, [], 216).breaks).toEqual([])
    const g = pageGeometry(DEFAULT_MARGINS, on())
    expect(solve(tall, g.contentH, [], g.band).breaks).toEqual([{ pos: 10, remaining: 891 }])
  })

  it("a split keeps one line fewer when the band takes its room", () => {
    const para = { pos: 0, height: 960, splits: Array.from({ length: 39 }, (_, i) => ({ pos: i + 1, height: (i + 1) * 24 })) }
    expect(solve([para], 931, [], 216).breaks).toEqual([{ pos: 38, remaining: 931 - 912 }])
    expect(solve([para], 901, [], 246).breaks).toEqual([{ pos: 37, remaining: 901 - 888 }])
  })
})

describe("the pass and the plugin with a band", () => {
  const p = (s: string) => schema.nodes.paragraph.create({ spaceAfter: 0 }, schema.text(s))
  const doc = schema.nodes.doc.create(null, [p("a"), p("b"), p("c")])
  const fake = { measure: () => ({ height: 310, splitCandidates: null }), invalidate() {} }

  it("the pass solves in the shorter text area and reports the geometry it used", () => {
    const geometry = pageGeometry(DEFAULT_MARGINS, on({ position: "TOP" }))
    const { layout } = runPass({ doc, geometry, measurers: [fake], dirty: null, full: false, cache: new WeakMap() })
    expect(layout.breaks).toEqual([{ pos: 6, remaining: 281 }])
    expect(layout.pages.map((pg) => pg.start)).toEqual([0, 1147])
    expect(layout.geometry.pageNumber.position).toBe("TOP")
    const offLayout = runPass({ doc, geometry: pageGeometry(DEFAULT_MARGINS), measurers: [fake], dirty: null, full: false, cache: new WeakMap() }).layout
    expect(offLayout.breaks).toEqual([])
  })

  it("a page-number change asks for a full pass over the whole document, like a margin change", () => {
    const state = EditorState.create({ doc, plugins: [paginationPlugin()] })
    expect(paginationKey.getState(state)!.full).toBe(false)
    const next = state.apply(state.tr.setDocAttribute("pageNumber", on()))
    expect(next.doc.attrs.pageNumber).toEqual(on())
    const s = paginationKey.getState(next)!
    expect(s.full).toBe(true)
    expect(s.dirty).toEqual({ from: 0, to: doc.content.size })
  })
})
