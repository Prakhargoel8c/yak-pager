/**
 * The empty-document hint, as Tiptap's Placeholder extension draws it: a node
 * decoration on the empty block at the cursor (`is-empty`, plus
 * `is-editor-empty` when the whole document is empty) carrying
 * `data-placeholder`, which CSS shows. No text enters the document.
 */
import { Plugin } from "prosemirror-state"
import { Decoration, DecorationSet } from "prosemirror-view"

export function placeholder(text = "Write something …"): Plugin {
  return new Plugin({
    props: {
      decorations({ doc, selection }) {
        const first = doc.firstChild
        const emptyDoc = doc.childCount === 1 && !!first?.isTextblock && first.content.size === 0
        const { $anchor } = selection
        const node = $anchor.parent
        if (!node.isTextblock || node.content.size > 0 || $anchor.depth === 0) return null
        const cls = emptyDoc ? "is-empty is-editor-empty" : "is-empty"
        return DecorationSet.create(doc, [Decoration.node($anchor.before(), $anchor.after(), { class: cls, "data-placeholder": text })])
      },
    },
  })
}
