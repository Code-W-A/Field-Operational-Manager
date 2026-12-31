import { auth } from "@/lib/firebase/config";
import type { InstallationDocument } from "@/types/installation";
import { documentFileName } from "@/lib/work-documents/document-file-name";
import { renderInstallationPdf } from "./installation-render";
export { renderInstallationPdf } from "./installation-render";

export async function downloadInstallationPdf(
  snapshot: InstallationDocument,
  workId: string,
  sheetId?: string,
) {
  const token = await auth.currentUser?.getIdToken();
  const logoResponse = await fetch("/nrglogo.png");
  if (!logoResponse.ok) throw new Error("Logo-ul nu a putut fi inclus în PDF.");
  const logoBlob = await logoResponse.blob();
  const logoDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("Logo-ul nu a putut fi citit."));
    reader.readAsDataURL(logoBlob);
  });
  const doc = await renderInstallationPdf(
    snapshot,
    workId,
    sheetId,
    async (photo) => {
      const response = await fetch(
        `/api/lucrari/${encodeURIComponent(workId)}/installation/photos?sheetId=${encodeURIComponent(sheetId!)}&photoId=${encodeURIComponent(photo.id)}`,
        {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          credentials: "same-origin",
          cache: "no-store",
        },
      );
      if (!response.ok) throw new Error("Fotografia nu a putut fi inclusă în PDF.");
      return new Uint8Array(await response.arrayBuffer());
    },
    { logoDataUrl },
  );
  doc.save(sheetId
    ? documentFileName("Fisa montaj", snapshot.workNumber, snapshot.workDate)
    : documentFileName("Proces verbal instalare", snapshot.workNumber));
}
