"use client"

import * as React from "react"

// The page behind a floating window can be used, so it has to ask before it takes the user
// elsewhere or puts another record in a window that holds something not saved.
const windows = new Map<string, "unsaved" | "saving">()

/** False while a window is being saved, or when the user prefers to stay with what is not saved. */
export function mayLeaveWindows() {
  if ([...windows.values()].includes("saving")) return false
  return !windows.size || window.confirm("Renunțați la modificările nesalvate?")
}

// Menus and links. Rows that open a page from code call mayLeaveWindows themselves.
const guardLinks = (event: MouseEvent) => {
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null
  if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  if (link.hasAttribute("download") || (link.target && link.target !== "_self")) return
  if (!link.protocol.startsWith("http") || link.href.split("#")[0] === window.location.href.split("#")[0]) return
  if (mayLeaveWindows()) return
  event.preventDefault()
  event.stopPropagation()
}

/** Tells the page that the window around the caller holds something not saved, or is being saved. */
export function useUnsavedWindow(unsaved: boolean, saving = false) {
  const id = React.useId()
  const state = saving ? "saving" : unsaved ? "unsaved" : null
  React.useEffect(() => {
    if (!state) return
    if (!windows.size) document.addEventListener("click", guardLinks, true)
    windows.set(id, state)
    return () => {
      windows.delete(id)
      if (!windows.size) document.removeEventListener("click", guardLinks, true)
    }
  }, [id, state])
}
