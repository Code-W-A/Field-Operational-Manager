const LINK = /(https:\/\/[^\s;]+)/

/** The text of a log, its web addresses as short links: a photo's address alone takes several lines. */
export function LogText({ text }: { text: unknown }) {
  const parts = String(text ?? "").split(LINK)
  const links = parts.filter((part) => LINK.test(part))
  if (!links.length) return <>{parts[0]}</>
  let shown = 0
  return (
    <>
      {parts.map((part, index) =>
        LINK.test(part) ? (
          <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline"
            onClick={(event) => event.stopPropagation()}>
            {links.length > 1 ? `link ${++shown}` : "link"}
          </a>
        ) : part,
      )}
    </>
  )
}
