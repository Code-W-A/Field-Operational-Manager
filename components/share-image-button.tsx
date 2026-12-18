"use client"

import { useState, type MouseEvent } from "react"
import { Loader2, Share2 } from "lucide-react"
import { Button, type ButtonProps } from "@/components/ui/button"
import { useToast } from "@/hooks/use-toast"
import { shareImageFile } from "@/lib/share-image"

interface ShareImageButtonProps extends Omit<ButtonProps, "onClick"> {
  url: string
  fileName?: string | null
  shareTitle?: string
  label?: string
  iconOnly?: boolean
}

/** Buton „Partajează” care trimite poza ca fișier (ex. WhatsApp), nu ca link. */
export function ShareImageButton({
  url,
  fileName,
  shareTitle,
  label = "Partajează",
  iconOnly = false,
  variant = "outline",
  size = "sm",
  disabled,
  ...rest
}: ShareImageButtonProps) {
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)

  const onClick = async (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    if (busy) return
    setBusy(true)
    try {
      const result = await shareImageFile({ url, fileName, title: shareTitle })
      if (result === "copied") {
        toast({
          title: "Poza a fost copiată",
          description: "Browserul nu poate partaja direct. Lipește poza cu Ctrl+V (⌘+V) în WhatsApp.",
        })
      } else if (result === "downloaded") {
        toast({
          title: "Poza a fost descărcată",
          description: "Browserul nu poate partaja direct. Atașează fișierul descărcat în WhatsApp.",
        })
      }
    } catch (error) {
      console.error("share image", error)
      toast({
        title: "Nu s-a putut partaja poza",
        description: error instanceof Error ? error.message : "Încearcă din nou.",
        variant: "destructive",
      })
    } finally {
      setBusy(false)
    }
  }

  const Icon = busy ? Loader2 : Share2
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      disabled={disabled || busy || !url}
      onClick={(e) => void onClick(e)}
      title={label}
      aria-label={label}
      {...rest}
    >
      <Icon className={`h-4 w-4${busy ? " animate-spin" : ""}${iconOnly ? "" : " mr-2"}`} />
      {iconOnly ? null : label}
    </Button>
  )
}
