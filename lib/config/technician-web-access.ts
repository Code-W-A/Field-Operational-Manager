"use client"

import { useEffect, useState } from "react"
import type { User } from "firebase/auth"

async function requestAccess(user: User, mobileOnly?: boolean): Promise<boolean> {
  const token = await user.getIdToken()
  const response = await fetch("/api/technician/web-access", {
    method: mobileOnly === undefined ? "GET" : "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: mobileOnly === undefined ? undefined : JSON.stringify({ mobileOnly }),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  })
  const data = await response.json()
  if (!response.ok || typeof data.mobileOnly !== "boolean") throw new Error("Acces indisponibil")
  return data.mobileOnly
}

export function useTechnicianWebAccess(user: User, monitor: boolean) {
  const [mobileOnly, setMobileOnly] = useState<boolean>()
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let disposed = false
    let pending = false
    async function read() {
      if (pending) return
      pending = true
      try {
        const value = await requestAccess(user)
        if (!disposed) {
          setMobileOnly(value)
          setError("")
        }
      } catch {
        if (!disposed) setError("Accesul web nu a putut fi verificat.")
      } finally {
        pending = false
      }
    }
    void read()
    const refresh = () => {
      if (!document.hidden) void read()
    }
    if (monitor) {
      document.addEventListener("visibilitychange", refresh)
      window.addEventListener("focus", refresh)
    }
    const timer = monitor ? window.setInterval(refresh, 30000) : undefined
    return () => {
      disposed = true
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", refresh)
      window.removeEventListener("focus", refresh)
    }
  }, [user, monitor, retry])

  async function save(value: boolean) {
    if (monitor || saving || mobileOnly === undefined) return
    setSaving(true)
    setSaved(false)
    setError("")
    try {
      setMobileOnly(await requestAccess(user, value))
      setSaved(true)
    } catch {
      setError("Salvarea nu a putut fi confirmată. Reîncarcă setarea.")
    } finally {
      setSaving(false)
    }
  }

  return { mobileOnly, error, saving, saved, save, reload: () => setRetry(n => n + 1) }
}
