"use client"

import * as React from "react"

// Several windows may float at once: the one opened or pressed last is drawn above the others.
// A window opened from another one always stays above it: a small one would be lost under it.
let openWindows: { id: string; parent: string }[] = [] // from the bottom to the top
const orderListeners = new Set<() => void>()
const setOrder = (order: typeof openWindows) => {
  if (order.length === openWindows.length && order.every((item, index) => item === openWindows[index])) return
  openWindows = order
  orderListeners.forEach((notify) => notify())
}
const bringToFront = (id: string) => {
  const belongs = (item?: { id: string; parent: string }): boolean =>
    Boolean(item) && (item!.id === id || belongs(openWindows.find((other) => other.id === item!.parent)))
  setOrder([...openWindows.filter((item) => !belongs(item)), ...openWindows.filter((item) => belongs(item))])
}
const watchOrder = (notify: () => void) => {
  orderListeners.add(notify)
  return () => { orderListeners.delete(notify) }
}
/** How many windows are above this one. */
const windowsAbove = (id: string) => {
  const index = openWindows.findIndex((item) => item.id === id)
  return index < 0 ? 0 : openWindows.length - 1 - index
}

/** The floating window around, filled in by DialogContent. */
export const ParentWindow = React.createContext("")

// Keep touch/mobile dialogs modal; desktop windows may be moved and leave the page usable.
export function useFloatingDialog(open: boolean) {
  const id = React.useId()
  const parent = React.useContext(ParentWindow)
  const above = React.useSyncExternalStore(watchOrder, () => windowsAbove(id), () => 0)
  const [enabled, setEnabled] = React.useState(false)
  const [position, setPosition] = React.useState<{ x: number; y: number } | null>(null)
  const drag = React.useRef<{ x: number; y: number; left: number; top: number; width: number } | null>(null)

  React.useEffect(() => {
    const media = window.matchMedia("(min-width: 768px) and (pointer: fine)")
    const update = () => setEnabled(media.matches)
    update()
    media.addEventListener("change", update)
    return () => media.removeEventListener("change", update)
  }, [])

  React.useEffect(() => {
    if (!open || !enabled) {
      setPosition(null)
      drag.current = null
    }
  }, [open, enabled])

  React.useLayoutEffect(() => {
    if (!open || !enabled) return
    setOrder([...openWindows, { id, parent }])
    return () => setOrder(openWindows.filter((item) => item.id !== id))
  }, [open, enabled, id, parent])

  React.useEffect(() => {
    if (!enabled) return
    const move = (event: PointerEvent) => {
      const current = drag.current
      if (!current) return
      const width = window.innerWidth
      setPosition({
        x: Math.min(width - current.width / 2 - 8, Math.max(48 - current.width / 2, current.left + event.clientX - current.x)),
        y: Math.min(window.innerHeight - 48, Math.max(0, current.top + event.clientY - current.y)),
      })
    }
    const stop = () => { drag.current = null }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", stop)
    window.addEventListener("pointercancel", stop)
    return () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", stop)
      window.removeEventListener("pointercancel", stop)
    }
  }, [enabled])

  const onPointerDownCapture = (event: React.PointerEvent<HTMLDivElement>) => {
    if (enabled) bringToFront(id)
    if (!enabled || event.pointerType !== "mouse" || event.button !== 0) return
    const target = event.target as HTMLElement
    // A list or a window opened from this one is drawn elsewhere, but its presses arrive here too.
    if (!event.currentTarget.contains(target)) return
    if (target.closest("button, input, textarea, select, a, [role='button'], [data-no-dialog-drag]")) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (event.clientY - rect.top > 60 && !target.closest(".cursor-move")) return
    if (event.nativeEvent.offsetX > target.clientWidth && target.scrollHeight > target.clientHeight) return // scrollbar
    // Position is stored as the horizontal centre and the upper edge of the window.
    drag.current = { x: event.clientX, y: event.clientY, left: rect.left + rect.width / 2, top: rect.top, width: rect.width }
    event.preventDefault()
  }

  return {
    enabled,
    contentProps: {
      floating: enabled,
      windowId: id,
      onPointerDownCapture,
      style: enabled
        ? {
            ...(position && { left: position.x, top: position.y, transform: "translateX(-50%)" }),
            // The others go under the front one, which stays under its own dialogs (z-[110]),
            // and above the overlay of a dialog opened earlier (z-[100]).
            ...(above > 0 && { zIndex: 110 - Math.min(above, 9) }),
          }
        : undefined,
    },
  }
}
