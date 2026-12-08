/**
 * What pagination places: one walk over the document into the units the
 * solver stacks. Lists are walked into and a table is placed row by row, the
 * rows a merged cell joins moving as one group; a block that opens its item,
 * list or table starts its unit there, so a break
 * before it falls before the container (an item is never parted from its
 * marker). The pass, the Pretext/DOM comparison and the print cutter all
 * walk the document through here.
 */
import type { Node as PMNode } from "prosemirror-model"
import { TableMap } from "prosemirror-tables"
import { LIST, TABLE, blockStyle } from "./typography"

/** splittable: may break at a line boundary. atomic: moves whole. forced: ends its page after itself. */
export type UnitKind = "splittable" | "atomic" | "forced"

export interface Unit {
  node: PMNode
  /** Where the unit starts: the node, or the item, list or table it opens. */
  pos: number
  /** Where the node itself is. */
  at: number
  end: number
  /** Split candidates are relative to this. */
  contentStart: number
  kind: UnitKind
  /** Indent from the column in px: LIST.indent per enclosing list. */
  inset: number
  /** The font size and family set by the list items around it, the nearest first. */
  font?: { size: number | null; family: string | null }
  /** A table's rows from `index`: one, or the `count` a merged cell joins. `node` is the first. */
  row?: { table: PMNode; index: number; count: number }
  /** Height beyond the node's own box: a table's top border and tail, on its first and last row. */
  extra: number
  /** The block's margins. Between two units the larger of one's `after` and the next's `before` shows, through any list or item around them. */
  before: number
  after: number
}

function unitKind(node: PMNode): UnitKind {
  if (node.type.name === "pageBreak") return "forced"
  if (node.type.name === "paragraph") return "splittable"
  return "atomic"
}

export const isList = (node: PMNode) => node.type.name === "bulletList" || node.type.name === "orderedList"

/** How many rows each group holds: a group ends at the first row boundary no cell spans. */
export function rowGroups(table: PMNode): number[] {
  const map = TableMap.get(table)
  const groups: number[] = []
  let count = 1
  for (let r = 0; r + 1 < map.height; r++) {
    let joined = false
    for (let c = 0; c < map.width && !joined; c++) joined = map.map[r * map.width + c] === map.map[(r + 1) * map.width + c]
    if (joined) count++
    else {
      groups.push(count)
      count = 1
    }
  }
  groups.push(count)
  return groups
}

/** The blocks of `parent` (content at `start`), the first opening at `lead` when given. */
function walk(parent: PMNode, start: number, inset: number, font: Unit["font"], lead: number | null, out: Unit[]) {
  parent.forEach((node, offset, index) => {
    const at = start + offset
    const pos = index === 0 && lead != null ? lead : at
    if (isList(node)) {
      node.forEach((item, itemOffset, itemIndex) => {
        const itemAt = at + 1 + itemOffset
        const { fontSize, fontFamily } = item.attrs
        const own = fontSize == null && fontFamily == null ? font : { size: fontSize ?? font?.size ?? null, family: fontFamily ?? font?.family ?? null }
        walk(item, itemAt + 1, inset + LIST.indent, own, itemIndex === 0 ? pos : itemAt, out)
      })
      return
    }
    if (node.type.name === "table") {
      const groups = rowGroups(node)
      let [index, rowAt] = [0, at + 1]
      groups.forEach((count, g) => {
        let size = 0
        for (let i = index; i < index + count; i++) size += node.child(i).nodeSize
        const last = g === groups.length - 1
        out.push({
          node: node.child(index),
          pos: g === 0 ? pos : rowAt,
          at: rowAt,
          end: last ? at + node.nodeSize : rowAt + size,
          contentStart: rowAt + 1,
          kind: "atomic",
          inset,
          font,
          row: { table: node, index, count },
          extra: (g === 0 ? TABLE.border : 0) + (last ? TABLE.tail : 0),
          before: 0,
          after: 0,
        })
        index += count
        rowAt += size
      })
      return
    }
    const style = blockStyle(node)
    out.push({
      node,
      pos,
      at,
      end: at + node.nodeSize,
      contentStart: at + 1,
      kind: unitKind(node),
      inset,
      font,
      extra: 0,
      before: style?.before ?? 0,
      after: style?.after ?? 0,
    })
  })
}

export function units(doc: PMNode): Unit[] {
  const out: Unit[] = []
  walk(doc, 0, 0, undefined, null, out)
  return out
}

/** What a break at `pos` sits in: the lists around it (one LIST.indent each), and the table's column count when it falls between two rows. */
export function breakSite(doc: PMNode, pos: number): { inset: number; columns: number } {
  const $pos = doc.resolve(pos)
  let lists = 0
  for (let d = 1; d <= $pos.depth; d++) if (isList($pos.node(d))) lists++
  const columns = $pos.parent.type.name === "table" ? TableMap.get($pos.parent).width : 0
  return { inset: lists * LIST.indent, columns }
}
