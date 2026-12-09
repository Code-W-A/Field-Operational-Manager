/**
 * Comutatorul pentru tehnicieni pe web (aplicația Next.js).
 *
 * true  → tehnicienii lucrează în web: tichete, pontaj, rapoarte.
 * false → tehnicienii văd ecranul „Folosește aplicația mobilă FOM" și sunt trimiși în
 *         aplicația FOM de pe telefon.
 *
 * Se schimbă doar aici, în cod (fără variabile de mediu), apoi deploy.
 */
export const TECHNICIAN_WEB_ACCESS = true
