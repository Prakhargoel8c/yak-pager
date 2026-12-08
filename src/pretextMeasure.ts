/**
 * Measuring without the DOM: paragraph, heading and table row heights, and
 * the line boundaries the solver splits at, computed with Pretext from the
 * node's text and marks. Null for anything it can't model; the DOM path
 * (measure.ts) is the reference and the fallback. Block styles come from
 * typography.ts, the table the editor's CSS is generated from.
 */
import type { Mark, Node as PMNode } from "prosemirror-model"
import { TableMap } from "prosemirror-tables"
import type { EditorView } from "prosemirror-view"
import {
  layoutNextRichInlineLineRange,
  materializeRichInlineLineRange,
  prepareRichInline,
  walkRichInlineLineRanges,
} from "@chenglou/pretext/rich-inline"
import type { PreparedRichInline, RichInlineItem, RichInlineLineRange } from "@chenglou/pretext/rich-inline"
import type { MeasuredBlock } from "./measure"
import type { SplitCandidate } from "./solver"
import { columnWidths, spansWholeGroup, tableColumns } from "./tables"
import type { InlineAtoms } from "./inlineAtoms"
import { TABLE, TEXT_FLOW, blockStyle, cellBlockStyle } from "./typography"
import type { BlockStyle } from "./typography"
import type { Unit } from "./units"

/**
 * Chrome lays text out in 1/64px units, and its widths drift from canvas by
 * less than that on lines mixing fonts. A line this close to the column
 * edge may or may not fit, so the browser decides it (fitsInBrowser).
 */
const EDGE = 1 / 64

interface InlineBox {
  /** Line-box top to baseline. */
  above: number
  /** Baseline to line-box bottom. */
  below: number
}

const inlineBoxes = new Map<string, InlineBox>()

const edgeFits = new Map<string, boolean>()

/** A web font that finished loading has new metrics. */
export function clearInlineBoxes(): void {
  inlineBoxes.clear()
  edgeFits.clear()
}

/** Whether the browser keeps this text on one line at `width`: laid out once in a hidden probe, and cached. */
function fitsInBrowser(runs: { text: string; font: string; chipPadX: number | null }[], width: number): boolean {
  const key = `${width}|${runs.map((r) => `${r.font}\u0000${r.chipPadX}\u0000${r.text}`).join("\u0001")}`
  let fits = edgeFits.get(key)
  if (fits === undefined) {
    const probe = document.createElement("div")
    probe.style.cssText = `position:absolute;visibility:hidden;left:-9999px;top:0;width:${width}px;${TEXT_FLOW}`
    for (const run of runs) {
      const span = document.createElement("span")
      span.style.font = run.font
      if (run.chipPadX !== null) span.style.cssText += `;display:inline-block;white-space:nowrap;padding:0 ${run.chipPadX}px`
      span.textContent = run.text
      probe.append(span)
    }
    document.body.append(probe)
    const first = probe.firstChild!.firstChild as Text
    const last = probe.lastChild!.firstChild as Text
    const range = document.createRange()
    range.setStart(first, 0)
    range.setEnd(first, 1)
    const firstRect = range.getBoundingClientRect()
    range.setStart(last, last.length - 1)
    range.setEnd(last, last.length)
    const lastRect = range.getBoundingClientRect()
    // Same line when the glyph boxes overlap by over half the shorter: runs in different fonts or sizes sit at different tops.
    const overlap = Math.min(firstRect.bottom, lastRect.bottom) - Math.max(firstRect.top, lastRect.top)
    fits = overlap > 0.5 * Math.min(firstRect.height, lastRect.height)
    probe.remove()
    edgeFits.set(key, fits)
  }
  return fits
}

/** The block's line ranges at `width`; a line within EDGE of the column is settled by the browser. */
function lineRanges(prepared: PreparedRichInline, items: RichInlineItem[], width: number): RichInlineLineRange[] {
  const ranges: RichInlineLineRange[] = []
  let close = false
  walkRichInlineLineRanges(prepared, width + EDGE, (range) => {
    ranges.push(range)
    if (range.width > width - EDGE) close = true
  })
  if (!close) return ranges

  ranges.length = 0
  let cursor: RichInlineLineRange["end"] | undefined
  for (;;) {
    const loose = layoutNextRichInlineLineRange(prepared, width + EDGE, cursor)
    if (!loose) break
    let range = loose
    if (loose.width > width - EDGE) {
      const runs = materializeRichInlineLineRange(prepared, loose).fragments
        .map((f) => ({ text: f.text, font: items[f.itemIndex].font, chipPadX: items[f.itemIndex].break === "never" ? (items[f.itemIndex].extraWidth ?? 0) / 2 : null }))
        .filter((r) => r.text.length > 0)
      while (runs.length > 0) {
        const last = runs[runs.length - 1]
        const text = last.text.replace(/\s+$/, "")
        if (text) {
          runs[runs.length - 1] = { ...last, text }
          break
        }
        runs.pop()
      }
      if (runs.length > 0 && !fitsInBrowser(runs, width)) {
        range = layoutNextRichInlineLineRange(prepared, width - EDGE, cursor) ?? loose
      }
    }
    ranges.push(range)
    cursor = range.end
  }
  return ranges
}

/**
 * Where an inline box of `size`px `family` text at a unitless `lineHeight`
 * sits around the baseline. The split above and below the baseline follows
 * the font's ascent and descent, so a line mixing two fonts is taller than
 * either alone; and WebKit rounds line heights down to whole pixels (22px ×
 * 1.3 is 28 there, 28.6 in Chrome and Firefox). Probed once per font and
 * size from a hidden element.
 */
function inlineBox(family: string, size: number, lineHeight: number, chip = false): InlineBox {
  const key = `${family}/${size}/${lineHeight}/${chip}`
  let box = inlineBoxes.get(key)
  if (box === undefined) {
    const probe = document.createElement("div")
    probe.style.cssText = `position:absolute;visibility:hidden;left:-9999px;top:0;white-space:nowrap;font-family:${family};font-size:${size}px;line-height:${lineHeight}`
    const baseline = document.createElement("span")
    baseline.style.cssText = "display:inline-block;width:0;height:0"
    // An inline-block's box is laid out as a block, and can sit a pixel off where an inline box of the same font would.
    const inner = document.createElement("span")
    if (chip) inner.style.display = "inline-block"
    inner.textContent = "x"
    probe.append(inner, baseline)
    document.body.append(probe)
    const rect = (chip ? inner : probe).getBoundingClientRect()
    const above = baseline.getBoundingClientRect().top - rect.top
    box = { above, below: rect.height - above }
    probe.remove()
    inlineBoxes.set(key, box)
  }
  return box
}

/** From the highest top to the lowest bottom of the line's inline boxes. */
function lineHeightOf(boxes: InlineBox[]): number {
  let above = 0
  let below = 0
  for (const b of boxes) {
    above = Math.max(above, b.above)
    below = Math.max(below, b.below)
  }
  return above + below
}

/** `strong` is `font-weight: bolder` in the UA stylesheet. */
const bolder = (weight: number) => (weight < 600 ? 700 : 900)

interface RunFont {
  size: number
  weight: number
  italic: boolean
  family: string
}

/** `fixed`: the element sets its own weight and family, so only size and slant come from the marks around it. */
function marksFont(marks: readonly Mark[], base: BlockStyle, column: Column, fixed = false): RunFont {
  const run: RunFont = { size: base.size, weight: base.weight, italic: false, family: column.family }
  for (const mark of marks) {
    if (mark.type.name === "strong" && !fixed) run.weight = bolder(base.weight)
    else if (mark.type.name === "em") run.italic = true
    else if (mark.type.name === "fontSize") run.size = mark.attrs.size as number
    else if (mark.type.name === "fontFamily" && !fixed) run.family = mark.attrs.family as string
  }
  return run
}

const cssFont = (run: RunFont) => `${run.italic ? "italic " : ""}${run.weight} ${run.size}px ${run.family}`

function runFont(marks: readonly Mark[], base: BlockStyle, column: Column, fixed = false): { font: string; family: string; size: number } {
  const run = marksFont(marks, base, column, fixed)
  return { font: cssFont(run), family: run.family, size: run.size }
}

/**
 * A run's inline box. The fontSize span sits outside the fontFamily span, so
 * around a run in another family it is a box of that size in the block's
 * family, and counts on the run's lines too.
 */
function runBox(run: { family: string; size: number }, column: Column, lineHeight: number): InlineBox {
  const own = inlineBox(run.family, run.size, lineHeight)
  if (run.family === column.family) return own
  const outer = inlineBox(column.family, run.size, lineHeight)
  return { above: Math.max(own.above, outer.above), below: Math.max(own.below, outer.below) }
}

/** The editor's text column: its content width and font-family, and the paragraph font size when a list item sets one. */
export interface Column {
  width: number
  family: string
  size?: number | null
}

interface Line {
  height: number
  /** Node-local offset of the line's first non-space character, or null for a line without one. */
  pos: number | null
}

export function measureWithPretext(unit: Unit, column: Column, inlineAtoms: InlineAtoms = {}): MeasuredBlock | null {
  const inner = { width: column.width - unit.inset, family: unit.font?.family ?? column.family, size: unit.font?.size }
  if (unit.row) return measureRows(unit.row, inner, inlineAtoms)
  const style = blockStyle(unit.node)
  if (!style) return null
  const m = measureText(unit.node, style, inner, inlineAtoms)
  return m && { height: m.height, splitCandidates: unit.kind === "splittable" && m.splits.length > 0 ? m.splits : null }
}

/**
 * A group of rows: each row is as tall as its tallest cell (its blocks stacked
 * at the cell's content width, plus padding and bottom border). A cell keeps
 * its blocks' margins inside: the first's above and the last's below stay
 * whole, and two between blocks collapse to the larger. A cell merged across
 * all the rows stretches the group to its own height. Null for a
 * group with a merged cell over only some of its rows (spansWholeGroup).
 */
function measureRows({ table, index, count }: NonNullable<Unit["row"]>, column: Column, inlineAtoms: InlineAtoms): MeasuredBlock | null {
  if (!spansWholeGroup(table, index, count)) return null
  const map = TableMap.get(table)
  const widths = columnWidths(tableColumns(table), column.width)
  const rows = new Array<number>(count).fill(0)
  let merged = 0
  const seen = new Set<number>()
  for (let r = index; r < index + count; r++) {
    for (let c = 0; c < map.width; c++) {
      const pos = map.map[r * map.width + c]
      if (seen.has(pos)) continue
      seen.add(pos)
      const cell = table.nodeAt(pos)!
      const { left, right, top, bottom } = map.findCell(pos)
      const outer = widths.slice(left, right).reduce((a, b) => a + b, 0)
      const width = outer - 2 * TABLE.padX - TABLE.border
      const header = cell.type.name === "tableHeader"
      let height = 2 * TABLE.padY + TABLE.border
      let after = 0
      for (let i = 0; i < cell.childCount; i++) {
        const style = cellBlockStyle(cell.child(i), header)
        const m = style && measureText(cell.child(i), style, { ...column, width }, inlineAtoms)
        if (!m) return null
        height += (i === 0 ? style.before : Math.max(after, style.before)) + m.height
        after = style.after
      }
      height += after
      if (bottom - top === 1) rows[r - index] = Math.max(rows[r - index], height)
      else merged = Math.max(merged, height)
    }
  }
  return { height: Math.max(merged, rows.reduce((a, b) => a + b, 0)), splitCandidates: null }
}

/**
 * Line heights follow CSS for a unitless line-height: each run's inline box
 * sits on the baseline, and a line spans from the highest top to the lowest
 * bottom, the block's own strut included. The height is the block's box: its
 * margins are the solver's.
 */
function measureText(node: PMNode, style: BlockStyle, column: Column, inlineAtoms: InlineAtoms): { height: number; splits: SplitCandidate[] } | null {
  if (column.size != null && node.type.name === "paragraph") style = { ...style, size: column.size }
  const strut = inlineBox(column.family, style.size, style.lineHeight)
  const items: RichInlineItem[] = []
  const starts: number[] = []
  const boxes: InlineBox[] = []
  // An atom is one position: a line can start a page only where the atom starts.
  const atoms: boolean[] = []
  let supported = true
  node.forEach((child, offset) => {
    const resolve = Object.hasOwn(inlineAtoms, child.type.name) ? inlineAtoms[child.type.name] : null
    atoms.push(resolve !== null)
    const atom = resolve?.(child)
    if (child.isText) {
      const run = runFont(child.marks, style, column)
      items.push({ text: child.text!, font: run.font })
      boxes.push(runBox(run, column, style.lineHeight))
    } else if (atom?.text && atom.chip) {
      const { chip } = atom
      const run = runFont(child.marks, { ...style, weight: chip.weight }, { ...column, family: chip.family }, true)
      items.push({ text: atom.text, font: run.font, break: "never", extraWidth: 2 * chip.padX })
      // The mark spans around the chip are inline boxes in the text's font: they count on its line too.
      const around = runFont(child.marks, style, column)
      const [own, wrap] = [inlineBox(run.family, run.size, style.lineHeight, true), runBox(around, column, style.lineHeight)]
      boxes.push({ above: Math.max(own.above, wrap.above), below: Math.max(own.below, wrap.below) })
    } else if (atom?.text) {
      // Breakable text. The mark spans around it stay inline boxes in the marks' font, under the atom's own.
      const around = marksFont(child.marks, style, column)
      const wrap = runBox(around, column, style.lineHeight)
      const { font } = atom
      if (!font) {
        items.push({ text: atom.text, font: cssFont(around) })
        boxes.push(wrap)
      } else {
        const run: RunFont = {
          size: font.size ?? around.size,
          family: font.family ?? around.family,
          weight: font.bold ? bolder(style.weight) : around.weight,
          italic: around.italic || font.italic === true,
        }
        const own = inlineBox(run.family, run.size, style.lineHeight)
        items.push({ text: atom.text, font: cssFont(run) })
        boxes.push({ above: Math.max(own.above, wrap.above), below: Math.max(own.below, wrap.below) })
      }
    } else if (child.type.name === "hard_break") {
      items.push({ text: "\n", font: runFont([], style, column).font })
      boxes.push(strut)
    } else {
      supported = false
    }
    starts.push(offset)
  })
  if (!supported) return null

  const lines: Line[] = []
  if (items.length > 0) {
    const prepared = prepareRichInline(items, { whiteSpace: "pre-wrap" })
    for (const range of lineRanges(prepared, items, column.width)) {
      const line = materializeRichInlineLineRange(prepared, range)
      const onLine = [strut]
      let pos: number | null = null
      let found = false
      for (const fragment of line.fragments) {
        if (fragment.text.length > 0) onLine.push(boxes[fragment.itemIndex])
        if (found) continue
        const k = fragment.text.search(/\S/)
        if (k < 0) continue
        found = true
        if (!atoms[fragment.itemIndex]) pos = starts[fragment.itemIndex] + fragment.sourceStart + k
        else if (fragment.sourceStart + k === 0) pos = starts[fragment.itemIndex]
      }
      lines.push({ height: lineHeightOf(onLine), pos })
    }
  }
  // An empty block still renders one line, and a trailing hard break gets a
  // line of its own from ProseMirror's trailing <br>; Pretext counts neither.
  if (lines.length === 0 || node.lastChild?.type.name === "hard_break") {
    lines.push({ height: lineHeightOf([strut]), pos: null })
  }

  let top = 0
  const splits: SplitCandidate[] = []
  lines.forEach((line, i) => {
    if (i > 0 && line.pos !== null) splits.push({ pos: line.pos, height: top })
    top += line.height
  })
  return { height: top, splits }
}

/** One layout read per pass: the column inside the editor's side padding (the page margin), and its font-family. */
export function editorColumn(view: EditorView): Column {
  const style = getComputedStyle(view.dom)
  return {
    width: view.dom.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
    family: style.fontFamily,
  }
}
