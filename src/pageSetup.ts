/** Page setup: one dialog holding the document's margins and page-number settings. */
import type { Command } from "prosemirror-state"
import type { EditorView } from "prosemirror-view"
import { buildMarginsControl } from "./marginsControl"
import { buildPageNumberControl } from "./pageNumberControl"

export function buildPageSetup(view: EditorView, run: (cmd: Command) => () => void) {
  const margins = buildMarginsControl(view, run)
  const pageNumbers = buildPageNumberControl(view, run)

  const dialog = document.createElement("dialog")
  dialog.className = "page-setup"
  const section = (title: string, body: HTMLElement) => {
    const s = document.createElement("section")
    const h = document.createElement("h3")
    h.textContent = title
    s.append(h, body)
    return s
  }
  const title = document.createElement("h2")
  title.textContent = "Page setup"
  const done = document.createElement("button")
  done.type = "button"
  done.className = "page-setup-done"
  done.textContent = "Done"
  done.onclick = () => dialog.close()
  dialog.append(title, section("Margins", margins.el), section("Page numbers", pageNumbers.el), done)
  dialog.onclick = (e) => {
    if (e.target === dialog) dialog.close()
  }
  dialog.onclose = () => view.focus()

  const open = document.createElement("button")
  open.className = "page-setup-open"
  open.textContent = "Page setup"
  open.title = "Margins and page numbers"
  open.onclick = () => dialog.showModal()

  const el = document.createElement("span")
  el.append(open, dialog)
  const sync = () => {
    margins.sync()
    pageNumbers.sync()
  }
  return { el, sync }
}
