"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { useFloatingDialog } from "@/components/ui/floating-dialog"
import { useUnsavedWindow } from "@/components/ui/unsaved-windows"

interface FloatingWindowProps {
  open: boolean
  /** Called with false by X and Esc; the owner may ask first and stay open. */
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  trigger?: React.ReactNode
  className?: string
  /** Something in the window is not saved: the page asks before leaving it. */
  unsaved?: boolean
  saving?: boolean
  /** On phones a tap beside the window closes it, as X does. */
  dismissOutside?: boolean
  children: React.ReactNode
}

/**
 * A work window. With a mouse it floats: it is moved by its title, which stays on screen, and the
 * page behind it can be used. On phones and tablets it is the usual dialog.
 */
export function FloatingWindow({
  open,
  onOpenChange,
  title,
  description,
  trigger,
  className,
  unsaved = false,
  saving = false,
  dismissOutside = false,
  children,
}: FloatingWindowProps) {
  const { enabled, contentProps } = useFloatingDialog(open)
  const triggerRef = React.useRef<HTMLButtonElement>(null)
  useUnsavedWindow(open && unsaved, open && saving)

  return (
    <Dialog open={open} modal={!enabled} onOpenChange={onOpenChange}>
      {trigger && <DialogTrigger ref={triggerRef} asChild>{trigger}</DialogTrigger>}
      <DialogContent
        {...contentProps}
        className={cn(className, enabled && "flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0")}
        onPointerDownOutside={() => { if (dismissOutside && !enabled) onOpenChange(false) }}
        onCloseAutoFocus={(event) => {
          if (!enabled) return
          // The page may have been scrolled meanwhile: do not jump back to the button.
          event.preventDefault()
          triggerRef.current?.focus({ preventScroll: true })
        }}
      >
        <DialogHeader className={cn(enabled && "shrink-0 cursor-move border-b bg-slate-50 py-3 pl-6 pr-12")}>
          <DialogTitle className={cn(typeof title !== "string" && "flex items-center gap-2")}>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div data-no-dialog-drag className={enabled ? "grid gap-4 overflow-y-auto overscroll-contain p-6" : "contents"}>
          {children}
        </div>
      </DialogContent>
    </Dialog>
  )
}
