/**
 * Partajare imagine ca FIȘIER (nu link) – ex. către WhatsApp.
 *
 * Firebase Storage nu are CORS pentru originea aplicației, așa că `fetch` direct
 * eșuează; trecem prin proxy-ul same-origin `/api/image-proxy` (vezi route.ts).
 * Dacă browserul nu poate partaja fișiere, copiem poza în clipboard (lipire cu
 * Ctrl+V în WhatsApp Web) sau, ca ultimă variantă, o descărcăm. Nu trimitem link.
 */

export type ShareImageResult = "shared" | "cancelled" | "copied" | "downloaded"

const STORAGE_HOSTS = new Set(["firebasestorage.googleapis.com", "storage.googleapis.com"])

export function safeImageFileName(name: string | undefined | null, fallback = "fotografie.jpg") {
  const base = String(name || "").trim() || fallback
  return base.replace(/[^\w.\- \u00C0-\u024f]+/gi, "_").slice(0, 200) || fallback
}

function extensionFor(type: string) {
  if (type === "image/png") return "png"
  if (type === "image/webp") return "webp"
  if (type === "image/gif") return "gif"
  return "jpg"
}

async function fetchImageBlob(url: string): Promise<Blob> {
  const target = new URL(url, window.location.href)
  let response: Response
  if (STORAGE_HOSTS.has(target.hostname)) {
    response = await fetch(`/api/image-proxy?url=${encodeURIComponent(target.toString())}`, {
      credentials: "same-origin",
    })
  } else if (target.origin === window.location.origin || target.protocol === "blob:" || target.protocol === "data:") {
    response = await fetch(target.toString(), { credentials: "same-origin" })
  } else {
    response = await fetch(target.toString(), { mode: "cors", credentials: "omit" })
  }
  if (!response.ok) throw new Error(`Poza nu a putut fi încărcată (${response.status}).`)
  return response.blob()
}

async function toPngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob
  const bitmap = await createImageBitmap(blob)
  const canvas = document.createElement("canvas")
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("canvas indisponibil")
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close?.()
  return new Promise((resolve, reject) =>
    canvas.toBlob((png) => (png ? resolve(png) : reject(new Error("conversie PNG eșuată"))), "image/png"),
  )
}

async function copyToClipboard(blob: Blob): Promise<boolean> {
  try {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) return false
    const png = await toPngBlob(blob)
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })])
    return true
  } catch {
    return false
  }
}

function downloadBlob(blob: Blob, fileName: string) {
  const href = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = href
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(href), 10_000)
}

export async function shareImageFile(options: {
  url: string
  fileName?: string | null
  title?: string
}): Promise<ShareImageResult> {
  const blob = await fetchImageBlob(options.url)
  const type = blob.type.startsWith("image/") ? blob.type : "image/jpeg"
  let fileName = safeImageFileName(options.fileName)
  if (!/\.(jpe?g|png|webp|gif|heic)$/i.test(fileName)) fileName = `${fileName}.${extensionFor(type)}`
  const file = new File([blob], fileName, { type })

  if (typeof navigator.share === "function" && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: options.title || fileName })
      return "shared"
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError") return "cancelled"
      // NotAllowedError etc. → continuăm cu fallback-urile de mai jos
    }
  }

  if (await copyToClipboard(blob)) return "copied"
  downloadBlob(blob, fileName)
  return "downloaded"
}
