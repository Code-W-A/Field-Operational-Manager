import { Timestamp, type DocumentReference, type Transaction } from "firebase-admin/firestore";
import type { InstallationComment, InstallationCommentPage } from "@/types/installation";
import { check } from "./validation";

type CommentSequence = { lastAdded: number; lastAssigned: number; lastCreatedAt: Timestamp };
type CommentRange = { from: number; through: number };
type StoredComment = Omit<InstallationComment, "id" | "createdAt"> & {
  sequence: number;
  createdAt: Timestamp;
  authorUid: string;
};

const collection = (root: DocumentReference) => root.collection("installationComments");
const sequenceRef = (root: DocumentReference) => collection(root).doc("_sequence");
const present = (id: string, value: StoredComment): InstallationComment => ({
  id,
  text: value.text,
  authorName: value.authorName,
  createdAt: value.createdAt.toDate().toISOString(),
});

export async function prepareInstallationComment(
  tx: Transaction,
  root: DocumentReference,
  id: string,
  comment: Pick<StoredComment, "text" | "authorUid" | "authorName">,
) {
  const ref = collection(root).doc(id);
  const existing = (await tx.get(ref)).data() as StoredComment | undefined;
  if (existing) {
    check(existing.authorUid === comment.authorUid && existing.text === comment.text, "Identificator deja utilizat.", 409);
    return { comment: present(ref.id, existing), commit: null };
  }
  const stateRef = sequenceRef(root);
  const state = (await tx.get(stateRef)).data() as CommentSequence | undefined;
  const sequence = (state?.lastAdded || 0) + 1;
  const createdAt = Timestamp.fromMillis(Math.max(Date.now(), (state?.lastCreatedAt.toMillis() ?? 0) + 1));
  const data = { ...comment, sequence, createdAt };
  return {
    comment: present(ref.id, data),
    commit: () => {
      tx.create(ref, data);
      tx.set(stateRef, { lastAdded: sequence, lastAssigned: state?.lastAssigned || 0, lastCreatedAt: createdAt });
    },
  };
}

export async function prepareInstallationCommentAssignment(
  tx: Transaction,
  root: DocumentReference,
  sheetRef: DocumentReference,
  offlineStartedAt?: string,
) {
  const stateRef = sequenceRef(root);
  const state = (await tx.get(stateRef)).data() as CommentSequence | undefined;
  if (!state || state.lastAdded === state.lastAssigned) return null;

  let through = state.lastAdded;
  if (offlineStartedAt && state.lastCreatedAt.toMillis() > Date.parse(offlineStartedAt)) {
    const cutoff = Timestamp.fromDate(new Date(offlineStartedAt));
    const eligible = await tx.get(collection(root).where("createdAt", "<=", cutoff).orderBy("createdAt", "desc").limit(1));
    through = (eligible.docs[0]?.data() as StoredComment | undefined)?.sequence || 0;
  }
  if (through <= state.lastAssigned) return null;

  const range = { from: state.lastAssigned + 1, through };
  return () => {
    tx.update(stateRef, { lastAssigned: through });
    tx.create(sheetRef.collection("private").doc("comments"), range);
  };
}

export async function listInstallationComments(root: DocumentReference, cursor?: number): Promise<InstallationCommentPage> {
  const limit = 25;
  const query = collection(root).orderBy("sequence", "desc").limit(limit + 1);
  const rows = (await (cursor ? query.startAfter(cursor) : query).get()).docs;
  return {
    comments: rows.slice(0, limit).map((row) => present(row.id, row.data() as StoredComment)),
    nextCursor: rows.length > limit ? Number(rows[limit - 1].get("sequence")) : null,
  };
}

export async function readInstallationSheetComments(root: DocumentReference, sheetRef: DocumentReference) {
  const range = (await sheetRef.collection("private").doc("comments").get()).data() as CommentRange | undefined;
  if (!range) return [];
  const rows = await collection(root).orderBy("sequence").startAt(range.from).endAt(range.through).get();
  return rows.docs.map((row) => ({ id: row.id, text: (row.data() as StoredComment).text }));
}
