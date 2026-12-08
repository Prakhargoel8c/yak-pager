/**
 * Every layout a unit test computes is also cut into print pages and checked
 * (page count, each page's text, rows whole), so a new layout fixture is a
 * print fixture too.
 */
import { expect, vi } from "vitest"
import type { Node as PMNode } from "prosemirror-model"
import type { Layout } from "../src/layout"

vi.mock("../src/pass", async (importOriginal) => {
  const pass = await importOriginal<typeof import("../src/pass")>()
  const { cutPages } = await import("../src/cutter")

  const checkCut = (doc: PMNode, layout: Layout) => {
    const pages = cutPages(doc, layout.breaks)
    expect(pages.length, "one print page per layout page").toBe(layout.pages.length)
    const bounds = [0, ...layout.breaks.map((b) => b.pos), doc.content.size]
    const rows = new Set<PMNode>()
    doc.descendants((n) => void (n.type.name === "tableRow" && rows.add(n)))
    let [blocks, cutRows, printedRows] = [0, 0, 0]
    pages.forEach((page, k) => {
      expect(page.map((x) => x.node.textContent).join(""), `the text of print page ${k + 1}`).toBe(doc.textBetween(bounds[k], bounds[k + 1]))
      for (const piece of page) {
        piece.node.descendants((n) => {
          if (n.isTextblock) blocks++
          if (n.type.name !== "tableRow") return
          printedRows++
          if (!rows.has(n)) cutRows++
        })
        if (piece.node.isTextblock) blocks++
      }
    })
    let whole = 0
    doc.descendants((n) => void (n.isTextblock && whole++))
    const split = layout.breaks.filter((b) => doc.resolve(b.pos).parent.isTextblock).length
    expect(blocks, "a text block is printed once, or once per page it is split over").toBe(whole + split)
    expect(cutRows, "no table row is cut").toBe(0)
    expect(printedRows, "every table row is printed once").toBe(rows.size)
  }

  return {
    ...pass,
    runPass: (input: Parameters<typeof pass.runPass>[0]) => {
      const result = pass.runPass(input)
      checkCut(input.doc, result.layout)
      return result
    },
  }
})
