import { withSentryConfig } from "@sentry/nextjs"

/** @type {import('next').NextConfig} */
const nextConfig = {
  ...(process.env.NODE_ENV === "development" && process.env.FOM_TEST_DIST_DIR ? { distDir: process.env.FOM_TEST_DIST_DIR } : {}),
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
  // PDF font paths are resolved dynamically and must be included in server bundles.
  outputFileTracingIncludes: {
    "/api/remote-signatures{,/*}": ["./public/fonts/NotoSans-Regular.ttf", "./public/fonts/NotoSans-Bold.ttf", "./public/nrglogo.png"],
    "/api/technician/*": ["./public/fonts/NotoSans-Regular.ttf", "./public/fonts/NotoSans-Bold.ttf", "./public/nrglogo.png"],
    "/api/mobile/*": ["./public/fonts/NotoSans-Regular.ttf", "./public/fonts/NotoSans-Bold.ttf", "./public/nrglogo.png"],
    "/api/offer/*": ["./public/fonts/NotoSans-Regular.ttf", "./public/fonts/NotoSans-Bold.ttf", "./public/nrglogo.png"],
    "/api/lucrari/*/installation": ["./public/fonts/NotoSans-Regular.ttf", "./public/fonts/NotoSans-Bold.ttf", "./public/nrglogo.png"],
  },
  // Configurație pentru funcții native (cameră, locație)
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "Permissions-Policy",
            value: "camera=*, microphone=*, geolocation=*",
          },
        ],
      },
    ]
  },
  // Configurație pentru development cu HTTPS
  ...(process.env.NODE_ENV === "development" && {
    serverExternalPackages: ["@next/env"],
  }),
}

export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG || "popescu-pompiliu-ion-pfa",
  project: process.env.SENTRY_PROJECT || "fom-nextjs",
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  sourcemaps: {
    deleteSourcemapsAfterUpload: true,
  },
})
