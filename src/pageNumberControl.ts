/** Page numbers: where they sit and what they read, stored as the doc's `pageNumber` attr (one undoable step). */
import type { Command } from "prosemirror-state"
import type { EditorView } from "prosemirror-view"
import { pageNumberOf } from "./layout"
import type { PageNumber } from "./layout"

const KEYS = ["show", "showCount", "showOnFirstPage", "position", "alignment"] as const

function setPageNumber(change: Partial<PageNumber>): Command {
  return (state, dispatch) => {
    const now = pageNumberOf(state.doc.attrs.pageNumber)
    const next = { ...now, ...change }
    if (KEYS.every((k) => now[k] === next[k])) return false
    dispatch?.(state.tr.setDocAttribute("pageNumber", next))
    return true
  }
}

const PLACES = [["TOP", "Top"], ["BOTTOM", "Bottom"]] as const
const SIDES = [["LEFT", "left"], ["CENTER", "centre"], ["RIGHT", "right"]] as const

export function buildPageNumberControl(view: EditorView, run: (cmd: Command) => () => void) {
  const wrap = document.createElement("span")
  wrap.className = "pn-control"

  const sel = document.createElement("select")
  sel.className = "pn-select"
  sel.title = "Page numbers"
  sel.append(new Option("Off", "off"))
  for (const [position, place] of PLACES) for (const [alignment, side] of SIDES) sel.append(new Option(`${place} ${side}`, `${position} ${alignment}`))
  sel.onchange = () => {
    const [position, alignment] = sel.value.split(" ") as [PageNumber["position"], PageNumber["alignment"]]
    run(setPageNumber(sel.value === "off" ? { show: false } : { show: true, position, alignment }))()
  }

  const check = (cls: string, text: string, title: string, key: "showCount" | "showOnFirstPage") => {
    const label = document.createElement("label")
    label.title = title
    const input = document.createElement("input")
    input.type = "checkbox"
    input.className = cls
    input.onchange = () => run(setPageNumber({ [key]: input.checked }))()
    label.append(input, text)
    wrap.append(label)
    return input
  }
  wrap.append(sel)
  const count = check("pn-count", "Show the page count (3 of 12)", "Show the page count: 3 of 12", "showCount")
  const first = check("pn-first", "Show on the first page", "Show the number on the first page", "showOnFirstPage")

  const sync = () => {
    const n = pageNumberOf(view.state.doc.attrs.pageNumber)
    sel.value = n.show && n.position ? `${n.position} ${n.alignment ?? "LEFT"}` : "off"
    count.checked = n.showCount
    first.checked = n.showOnFirstPage
    wrap.classList.toggle("pn-off", sel.value === "off")
  }
  sync()
  return { el: wrap, sync }
}
