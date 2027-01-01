const WAITS_MS = [1000, 2000, 4000, 8000, 15000]
/** After this many refusals the account really has no right to its profile. */
const REFUSALS = 3

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/**
 * The profile of the signed-in user. A read that failed says nothing about the account (a weak
 * signal, too many connections): it is tried again, with growing waits, for as long as the same
 * user is signed in. Only a profile confirmed as missing, or refused again and again, is null.
 * `undefined`: another sign-in took its place meanwhile.
 */
export async function loadProfile<T>(
  read: () => Promise<T | null>,
  options: { current: () => boolean; onFailure?: (error: unknown, attempt: number) => void; wait?: (ms: number) => Promise<void> },
): Promise<T | null | undefined> {
  let refused = 0
  for (let attempt = 1; options.current(); attempt++) {
    try {
      const profile = await read()
      return options.current() ? profile : undefined
    } catch (error) {
      if (!options.current()) return undefined
      options.onFailure?.(error, attempt)
      if ((error as { code?: string })?.code === "permission-denied" && ++refused >= REFUSALS) return null
      await (options.wait || pause)(WAITS_MS[Math.min(attempt, WAITS_MS.length) - 1])
    }
  }
  return undefined
}
