"use client"

import { useEffect, useState } from "react"
import { usePathname, useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { signOut } from "@/lib/firebase/auth"

const ANDROID_PACKAGE = "ro.fom.teren"
const APP_SCHEME = "fom"
const PLAY_URL = `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`

/** Android Chrome opens the installed FOM app (or Google Play) without any change to the app. */
export function mobileAppIntent(pathname: string | null) {
  const match = pathname?.match(/^\/dashboard\/lucrari\/([^/]+)\/?$/)
  let path = ""
  try {
    if (match) path = `ticket/${encodeURIComponent(decodeURIComponent(match[1]))}`
  } catch {
    // A malformed id opens the app's home screen instead.
  }
  return `intent://${path}#Intent;scheme=${APP_SCHEME};package=${ANDROID_PACKAGE};S.browser_fallback_url=${encodeURIComponent(PLAY_URL)};end`
}

export function MobileAppGate() {
  const pathname = usePathname()
  const router = useRouter()
  const [android, setAndroid] = useState(false)
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    setAndroid(/Android/i.test(navigator.userAgent))
  }, [])

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50 p-6">
      <div className="w-full max-w-sm space-y-5 rounded-lg border bg-white p-6 text-center shadow-sm">
        <h1 className="text-xl font-semibold">Folosește aplicația mobilă FOM</h1>
        <p className="text-gray-600">
          Tichetele, pontajul și rapoartele se completează din aplicația FOM de pe telefon.
        </p>
        {android ? (
          <Button asChild className="w-full" size="lg">
            <a href={mobileAppIntent(pathname)}>Deschide aplicația FOM</a>
          </Button>
        ) : (
          <>
            <p className="text-gray-600">Deschide aplicația FOM pe telefonul Android.</p>
            <Button asChild className="w-full" variant="outline">
              <a href={PLAY_URL} target="_blank" rel="noopener noreferrer">
                Descarcă din Google Play
              </a>
            </Button>
          </>
        )}
        <Button
          variant="ghost"
          className="w-full"
          disabled={leaving}
          onClick={() => {
            setLeaving(true)
            void signOut()
              .catch(() => {})
              .finally(() => router.replace("/login"))
          }}
        >
          Deconectare
        </Button>
      </div>
    </div>
  )
}
