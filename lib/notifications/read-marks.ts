import { collection, onSnapshot, query, where, type Firestore } from "firebase/firestore"

/** Firestore takes at most 30 values in one `in`. */
const IDS_PER_QUERY = 30

/**
 * Follows which of these modifications the user has read. It asks only about them: a limit over
 * all the user's marks would leave some out once there are more, and read entries would be new again.
 * The first answer comes when every part has one.
 */
export function watchReadMarks(
  db: Firestore,
  userId: string,
  modificationIds: string[],
  onChange: (read: ReadonlySet<string>) => void,
): () => void {
  const parts: string[][] = []
  for (let i = 0; i < modificationIds.length; i += IDS_PER_QUERY) parts.push(modificationIds.slice(i, i + IDS_PER_QUERY))
  const answers: (string[] | undefined)[] = parts.map(() => undefined)
  const answer = (index: number, read: string[]) => {
    answers[index] = read
    if (answers.every((part) => part)) onChange(new Set(answers.flatMap((part) => part ?? [])))
  }
  const stops = parts.map((ids, index) =>
    onSnapshot(
      query(collection(db, "work_modifications_read"), where("userId", "==", userId), where("modificationId", "in", ids)),
      (snapshot) => answer(index, snapshot.docs.map((mark) => String(mark.data().modificationId))),
      (error) => {
        console.error("Marcajele „citit” ale modificărilor nu au putut fi încărcate:", error)
        answer(index, [])
      },
    ),
  )
  return () => stops.forEach((stop) => stop())
}
