/**
 * The app's inline atoms, as the Pretext measurer sees them. The pager knows
 * no atom by name: the app says, per node type, what text one shows and in
 * what font, so nothing here reads an app's attrs or parses its CSS.
 */
import type { Node as PMNode } from "prosemirror-model"

export interface InlineAtom {
  /** The text it shows. */
  text: string
  /** The font the atom sets on itself. A size or family here beats the marks around it; bold and italic add to them. */
  font?: { size?: number | null; family?: string | null; bold?: boolean; italic?: boolean }
  /** Drawn as one unbreakable inline-block in this weight and family with this side padding; only size and slant follow the marks. */
  chip?: { family: string; weight: number; padX: number }
}

/** By node name. Null for an atom Pretext can't model: its block is then read from the DOM. */
export type InlineAtoms = Record<string, (node: PMNode) => InlineAtom | null>
