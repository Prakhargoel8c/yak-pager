import { describe, it, expect } from "vitest"
import { schema } from "../src/schema"
import { HEADINGS, PARAGRAPH, blockStyle, typographyCSS } from "../src/typography"

describe("typography", () => {
  it("styles every text block type the schema has", () => {
    expect(blockStyle(schema.nodes.paragraph.create())).toBe(PARAGRAPH)
    for (const level of [1, 2, 3]) {
      expect(blockStyle(schema.nodes.heading.create({ level }))).toBe(HEADINGS[level])
    }
    expect(blockStyle(schema.nodes.horizontal_rule.create())).toBeNull()
    expect(blockStyle(schema.nodes.pageBreak.create())).toBeNull()
  })

  it("generates one rule per block type under the scope, in the given font", () => {
    const css = typographyCSS(".sheet", '"Kruti Dev", Georgia, serif')
    expect(css).toContain('.sheet { font-family: "Kruti Dev", Georgia, serif; font-size: 16px; line-height: 1.5;')
    expect(css).toContain("white-space: pre-wrap")
    expect(css).toContain(".sheet p { margin: 0px 0 10px; line-height: 1.5; }")
    expect(css).toContain(".sheet li { margin: 0; padding: 0; line-height: 0; }")
    expect(css).toContain(".sheet h1 { font-size: 28px; line-height: 1.25; margin: 18px 0 10px; font-weight: 700; }")
    expect(css).toContain(".sheet h2 { font-size: 22px; line-height: 1.3; margin: 16px 0 8px; font-weight: 700; }")
    expect(css).toContain(".sheet h3 { font-size: 18px; line-height: 1.35; margin: 12px 0 8px; font-weight: 600; }")
    expect(css).toContain(".sheet hr {")
    expect(css).toContain(".sheet [data-page-break] {")
    expect(css).not.toMatch(/^[^.\n@][^{]*\{/m)
  })

  it("drops the top margin of the block after a gap, through the lists and items that start there, five lists deep", () => {
    const css = typographyCSS(".x", "Georgia")
    const rule = css.split("\n\n").join("\n").match(/([^{}]*)\{ margin-top: 0 !important; \}/)![1]
    const selectors = rule.trim().split(",\n")
    const through = ":is(ul, ol, li)"
    expect(selectors[0]).toBe(".x div.page-gap + *")
    expect(selectors[1]).toBe(`.x div.page-gap + *${through} > :first-child`)
    expect(selectors[3]).toBe(`.x div.page-gap + *${through} > ${through}:first-child > ${through}:first-child > :first-child`)
    expect(selectors).toHaveLength(1 + 2 * 5)
    expect(css).not.toContain(":is(ul, ol) ".repeat(6))
    expect(css).toContain(`.x ${":is(ul, ol) ".repeat(5)}{ --list-w:`)
  })
})
