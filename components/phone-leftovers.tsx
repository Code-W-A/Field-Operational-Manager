import { leftoverForm, leftoverHeading, leftoverReason, phoneLeftovers } from "@/lib/work-documents/phone-leftovers"

/** What a technician filled in on the phone and did not enter the report. For the office, never for clients. */
export function PhoneLeftovers({ work, role, className = "" }: { work: unknown; role?: string; className?: string }) {
  const held = role === "client" ? [] : phoneLeftovers(work)
  if (!held.length) return null
  return (
    <div className={`space-y-3 ${className}`} data-testid="phone-leftovers">
      {held.map((one) => (
        <section key={one.id} aria-label={leftoverHeading(one)} className="min-w-0 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <h3 className="text-base font-semibold">{leftoverHeading(one)}</h3>
          <p>{leftoverReason(one.reason)}</p>
          <p className="mt-2 font-medium">{leftoverForm(one)}</p>
          {one.entries.length > 0 && (
            <dl className="mt-1 space-y-2">
              {one.entries.map(({ label, value }, index) => (
                <div key={index} className="break-words [overflow-wrap:anywhere]">
                  <dt className="font-medium">{label}</dt>
                  <dd className="whitespace-pre-wrap">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {one.photos.length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-2" aria-label="Fotografii">
              {one.photos.map((photo, index) => (
                <li key={photo.id}>
                  <a href={photo.url} target="_blank" rel="noopener noreferrer" aria-label={`Deschide fotografia ${index + 1}`}
                    className="block h-24 w-24 overflow-hidden rounded border border-amber-200 bg-white">
                    {/* eslint-disable-next-line @next/next/no-img-element -- a private file with its own access link */}
                    <img src={photo.url} alt={`Fotografia ${index + 1}`} loading="lazy" className="h-full w-full object-cover" />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  )
}
