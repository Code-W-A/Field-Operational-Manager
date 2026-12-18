"use client";
import { RemoteSignatureRequest } from "@/components/remote-signatures/request";

import { useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ShareImageButton } from "@/components/share-image-button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { SignaturePad } from "@/components/signature-pad";
import { useAuth } from "@/contexts/AuthContext";
import {
  installationApi,
  installationRequest,
} from "@/lib/installations/client";
import {
  commandId,
  formatInstallationCommandReport,
  installationCommandFailure,
  type InstallationCommandFailure,
} from "@/lib/installations/command-id";
import type {
  InstallationFields,
  InstallationSheet,
} from "@/types/installation";

import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { sheetStateLabel } from "./team";
import { InstallationSigningNotice } from "./signing-notice";
import { pdf, statuses, dateLabel } from "./shared";
export function InstallationSheetForm({
  workId,
  sheet,
  onSheet,
  onRefresh,
  onStopped,
  readOnly = false,
}: {
  workId: string;
  sheet: InstallationSheet;
  onSheet: (s: InstallationSheet) => void;
  onRefresh: () => Promise<void>;
  onStopped: () => void;
  readOnly?: boolean;
}) {
  const { userData } = useAuth();
  const [content, setContent] = useState<InstallationFields>({
    finding: sheet.finding,
    operations: sheet.operations,
    installationStatus: sheet.installationStatus,
    blockReason: sheet.blockReason,
    internalNote: sheet.internalNote || "",
  });
  const [technicianSignature, setTechSignature] = useState("");
  const [beneficiarySignature, setBeneficiarySignature] = useState("");
  const [beneficiaryName, setBeneficiaryName] = useState("");
  const [busy, setBusy] = useState(false);
  const commandPending = useRef(false);
  const [savingAction, setSavingAction] = useState<
    "save" | "stop" | "close" | null
  >(null);
  const [error, setError] = useState("");
  const [report, setReport] = useState<InstallationCommandFailure | null>(null);
  const [notice, setNotice] = useState("");
  const [dirty, setDirty] = useState(false);
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const signRequestId = useRef<string | null>(null);
  const router = useRouter();
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: MouseEvent) => {
      if (
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const link = (event.target as Element)?.closest?.(
        "a[href]",
      ) as HTMLAnchorElement | null;
      if (
        !link ||
        link.target === "_blank" ||
        link.hasAttribute("download") ||
        link.href === window.location.href
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      setPendingHref(link.href);
    };
    document.addEventListener("click", guard, true);
    return () => document.removeEventListener("click", guard, true);
  }, [dirty]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty]);
  const editable =
    !readOnly &&
    ["draft", "awaiting_signature"].includes(sheet.state) &&
    sheet.principalUid === userData?.uid;
  async function run(
    fn: () => Promise<void>,
    context: { action: string; requestIdIncluded: boolean },
  ) {
    if (commandPending.current) return;
    commandPending.current = true;
    setBusy(true);
    setError("");
    setReport(null);
    setNotice("");
    try {
      await fn();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Operația a eșuat.";
      setError(message);
      setReport(
        installationCommandFailure({
          ...context,
          workId,
          sheetId: sheet.id,
          revision: sheet.revision,
          state: sheet.state,
          message,
        }),
      );
    } finally {
      commandPending.current = false;
      setSavingAction(null);
      setBusy(false);
    }
  }
  async function save(close: boolean, deferred = false) {
    const signing = close && !deferred && sheet.state === "awaiting_signature";
    if (signing) signRequestId.current ||= commandId();
    const action = deferred ? "stop" : signing ? "sign" : close ? "close" : "save";
    await run(async () => {
      if (deferred && (technicianSignature || beneficiarySignature))
        throw new Error("Semnăturile nu sunt trimise prin oprirea lucrului. Închide și semnează fișa pentru a le salva pe server.");
      setSavingAction(deferred ? "stop" : close ? "close" : "save");
      const result = await installationRequest(installationApi(workId), {
        action,
        sheetId: sheet.id,
        fields: content,
        revision: sheet.revision,
        ...(signing ? { requestId: signRequestId.current } : {}),
        signatures: {
          technicianSignature,
          beneficiarySignature,
          beneficiaryName,
        },
      });
      onSheet(result.sheet);
      // Saving content does not persist the signatures held by this form.
      setDirty(!close && !!(technicianSignature || beneficiarySignature));
      if (deferred) {
        onStopped();
        return;
      }
      setNotice(
        close
          ? "Fișa zilei a fost închisă și semnată."
          : technicianSignature || beneficiarySignature
            ? "Conținutul ciornei a fost salvat. Semnăturile nu sunt încă salvate pe server; apasă «Semnează fișa» sau «Închide fișa zilei»."
            : "Ciorna a fost salvată. Fișa nu este încă semnată.",
      );
      if (close) await onRefresh();
    }, { action, requestIdIncluded: signing && !!signRequestId.current });
  }
  const change = (key: keyof InstallationFields, value: string) => {
    setContent((previous) => ({ ...previous, [key]: value }));
    setTechSignature("");
    setBeneficiarySignature("");
    setDirty(true);
  };
  const photoChanged = (next: InstallationSheet) => {
    setTechSignature("");
    setBeneficiarySignature("");
    onSheet(next);
  };
  return (
    <section className="space-y-5">
      {userData?.role !== "tehnician" && (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div>
              <h3 className="font-semibold">
                Fișa din {dateLabel(sheet.workDate)} · {sheet.principalName}
              </h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {sheet.state === "closed"
                  ? "Document semnat, disponibil pentru consultare și descărcare."
                  : sheet.state === "awaiting_signature"
                    ? "Conținutul poate fi modificat până la semnare."
                    : editable
                      ? "Completează fișa și salvează progresul înainte de închiderea zilei."
                      : "Doar principalul acestei fișe o poate modifica."}
              </p>
            </div>
            <Badge variant="secondary">
              {busy
                ? "Se salvează…"
                : dirty
                  ? "Modificări nesalvate"
                  : sheet.state === "closed"
                    ? "Semnată"
                    : sheet.state === "awaiting_signature"
                      ? "În așteptarea semnăturilor"
                      : "Ciornă salvată"}
            </Badge>
          </CardContent>
        </Card>
      )}
      <InstallationSigningNotice sheet={sheet} inactive={readOnly} />
      <InstallationCommandError error={error} report={report} />
      {notice && (
        <p role="status" className="text-green-700">
          {notice}
        </p>
      )}
      {!editable ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Tichete executate</CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              <ReadField title="Constatare la locație" value={sheet.finding} />
              <ReadField
                title="Operațiuni executate"
                value={sheet.operations}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Status și blocaj</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p>
                {sheet.state === "closed"
                  ? "Fișă semnată"
                  : sheetStateLabel(sheet)}{" "}
                · {statuses[sheet.installationStatus]}
              </p>
              {sheet.blockReason && (
                <ReadField
                  title="Motivul blocajului"
                  value={sheet.blockReason}
                />
              )}
            </CardContent>
          </Card>
          {sheet.internalNote !== undefined && (
            <Card>
              <CardHeader>
                <CardTitle className="text-lg">Notă internă</CardTitle>
              </CardHeader>
              <CardContent>
                <ReadField title="Nu apare în PDF" value={sheet.internalNote} />
              </CardContent>
            </Card>
          )}
          {sheet.documentSnapshot && (
            <Card>
              <CardHeader>
                <CardTitle className="text-lg">Semnături</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid gap-4 md:grid-cols-2">
                  {[
                    [
                      sheet.documentSnapshot.technicianName,
                      sheet.documentSnapshot.technicianSignature,
                    ],
                    [
                      sheet.documentSnapshot.beneficiaryName,
                      sheet.documentSnapshot.beneficiarySignature,
                    ],
                  ].map(([name, signature], i) => (
                    <div key={i} className="rounded-lg border p-4">
                      <p className="mb-3 text-sm font-medium">
                        {i === 0 ? "Tehnician" : "Beneficiar"}: {name}
                      </p>
                      <img
                        src={signature}
                        alt={
                          i === 0
                            ? "Semnătura tehnicianului"
                            : "Semnătura beneficiarului"
                        }
                        className="h-28 w-full object-contain"
                      />
                    </div>
                  ))}
                </div>
                <Button
                  className="mt-4"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => pdf(sheet.documentSnapshot!, workId, sheet.id),
                      { action: "pdf", requestIdIncluded: false },
                    )
                  }
                >
                  Descarcă PDF
                </Button>
              </CardContent>
            </Card>
          )}
        </>
      ) : (
        <>
          <fieldset disabled={busy} className="space-y-5">
            <FormSection
              title="Tichete executate"
              description="Constatarea și operațiunile sunt obligatorii la închiderea fișei."
            >
              <div>
                <Label htmlFor="installation-finding">
                  Constatare la locație *
                </Label>
                <Textarea
                  className="min-h-[140px] resize-y"
                  id="installation-finding"
                  maxLength={6000}
                  value={content.finding}
                  onChange={(e) => change("finding", e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="installation-operations">
                  Operațiuni executate *
                </Label>
                <Textarea
                  className="min-h-[140px] resize-y"
                  id="installation-operations"
                  maxLength={6000}
                  value={content.operations}
                  onChange={(e) => change("operations", e.target.value)}
                />
              </div>
            </FormSection>
            <FormSection
              title="Status și blocaj"
              description="Alege rezultatul instalării pentru această zi."
            >
              <div>
                <Label htmlFor="installation-status">Statusul instalării</Label>
                <select
                  id="installation-status"
                  className="block w-full rounded border p-2"
                  value={content.installationStatus}
                  onChange={(e) => change("installationStatus", e.target.value)}
                >
                  <option value="in_progress">În lucru</option>
                  <option value="blocked">Blocat</option>
                  <option value="completed">Finalizat</option>
                </select>
              </div>
              {content.installationStatus === "blocked" && (
                <div>
                  <Label htmlFor="installation-block">
                    Motivul blocajului *
                  </Label>
                  <Textarea
                    className="min-h-[140px] resize-y"
                    id="installation-block"
                    maxLength={6000}
                    value={content.blockReason}
                    onChange={(e) => change("blockReason", e.target.value)}
                  />
                </div>
              )}
            </FormSection>
            <FormSection
              title="Fotografii"
              description="Opționale. Maximum patru fotografii pe fișă, inclusiv cele deja salvate."
            >
              <div>
                <Label htmlFor="installation-photos">
                  Fotografii ({sheet.photos.length}/4)
                </Label>
                <Input
                  id="installation-photos"
                  type="file"
                  accept="image/*"
                  multiple
                  disabled={sheet.photos.length >= 4}
                  onChange={(e) => {
                    const files = Array.from(e.target.files || []);
                    e.target.value = "";
                    void run(async () => {
                      if (files.length + sheet.photos.length > 4)
                        throw new Error(
                          "Maximum 4 fotografii pe fișă, inclusiv cele salvate.",
                        );
                      for (const file of files) {
                        const compressed = await compressPhoto(file);
                        const form = new FormData();
                        form.set("sheetId", sheet.id);
                        form.set("file", compressed);
                        const result = await installationRequest(
                          `${installationApi(workId)}/photos`,
                          form,
                        );
                        photoChanged(result.sheet);
                      }
                    }, { action: "photo", requestIdIncluded: false });
                  }}
                />
              </div>
              <PhotoGallery
                workId={workId}
                sheet={sheet}
                editable={editable}
                busy={busy}
                run={run}
                onSheet={photoChanged}
              />
            </FormSection>
            <FormSection
              title="Notă internă"
              description="Vizibilă principalului și dispecerului / administratorului."
            >
              <div>
                <Label htmlFor="installation-note">
                  Notă internă — nu apare în PDF
                </Label>
                <Textarea
                  className="min-h-[140px] resize-y"
                  id="installation-note"
                  maxLength={6000}
                  value={content.internalNote}
                  onChange={(e) => change("internalNote", e.target.value)}
                />
              </div>
            </FormSection>
          </fieldset>

          <fieldset disabled={busy}>
            <FormSection
              title="Semnături"
              description="Confirmarea tichetelor de către tehnician și beneficiar."
            >
              <div className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  Închiderea zilei necesită ambele semnături. „Finalizat”
                  încheie și instalarea echipamentului.
                </p>
                <Label htmlFor="installation-beneficiary">
                  Numele beneficiarului *
                </Label>
                <Input
                  disabled={busy}
                  id="installation-beneficiary"
                  maxLength={200}
                  value={beneficiaryName}
                  onChange={(e) => {
                    setBeneficiaryName(e.target.value);
                    setTechSignature("");
                    setBeneficiarySignature("");
                    setDirty(true);
                  }}
                />
                <div className="grid gap-4 xl:grid-cols-2 [&>div]:min-w-0 [&_[class*=justify-between]]:flex-wrap [&_[class*=justify-between]]:gap-2">
                  <SignaturePad
                    title="Semnătura beneficiarului"
                    onClear={() => {
                      setBeneficiarySignature("");
                      setDirty(true);
                    }}
                    onSave={(value) => {
                      setBeneficiarySignature(value);
                      setDirty(true);
                    }}
                    existingSignature={beneficiarySignature}
                  />
                  <SignaturePad
                    title={`Semnătura tehnicianului — ${sheet.principalName}`}
                    onClear={() => {
                      setTechSignature("");
                      setDirty(true);
                    }}
                    onSave={(value) => {
                      setTechSignature(value);
                      setDirty(true);
                    }}
                    existingSignature={technicianSignature}
                  />
                </div>
              </div>
            </FormSection>
          </fieldset>
          <div className="sticky bottom-0 z-10 flex flex-col gap-3 rounded-lg border bg-background/95 p-4 shadow-sm backdrop-blur sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm text-muted-foreground">
              {busy
                ? "Se salvează…"
                : dirty
                  ? technicianSignature || beneficiarySignature
                    ? "Semnăturile nu sunt încă salvate pe server. Închide și semnează fișa înainte de a ieși."
                    : "Deschide o altă pagină numai după salvarea modificărilor."
                  : "Progresul completat este salvat."}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void save(false)}
              >
                Salvează ciorna
              </Button>
              {sheet.state === "draft" && <Button
                className="h-auto min-h-10 whitespace-normal bg-[#E8623D] text-white hover:bg-[#E8623D]/90"
                disabled={busy}
                aria-busy={savingAction === "stop"}
                onClick={() => void save(false, true)}
              >
                {savingAction === "stop" && (
                  <Loader2
                    aria-hidden="true"
                    className="h-4 w-4 animate-spin"
                  />
                )}
                Semnează ulterior
              </Button>}
              <Button
                disabled={
                  busy ||
                  !technicianSignature ||
                  !beneficiarySignature ||
                  !beneficiaryName.trim()
                }
                onClick={() => void save(true)}
              >
                {sheet.state === "awaiting_signature" ? "Semnează fișa" : "Închide fișa zilei"}
              </Button>
              {sheet.state === "awaiting_signature" && <RemoteSignatureRequest workId={workId} kind="sheet" sheetId={sheet.id} disabled={busy} contentKey={JSON.stringify(content)} prepare={async () => {
                if (!technicianSignature) throw new Error("Adaugă semnătura tehnicianului.");
                const result = await installationRequest(installationApi(workId), { action: "save", sheetId: sheet.id, fields: content, revision: sheet.revision });
                onSheet(result.sheet);
                return { technicianSignature, expectedVersion: result.sheet.revision };
              }} />}

            </div>
          </div>
        </>
      )}
      {!editable && !readOnly && sheet.state === "awaiting_signature" && sheet.canSign && (
        <InstallationDeferredSignatures
          key={sheet.id}
          workId={workId}
          sheet={sheet}
          onSheet={onSheet}
          onRefresh={onRefresh}
        />
      )}
      {!editable && (
        <FormSection
          title={`Fotografii · ${sheet.photos.length}/4`}
          description="Fotografiile atașate fișei de montaj."
        >
          <PhotoGallery
            workId={workId}
            sheet={sheet}
            editable={false}
            busy={busy}
            run={run}
            onSheet={onSheet}
          />
        </FormSection>
      )}
      <AlertDialog
        open={!!pendingHref}
        onOpenChange={(open) => {
          if (!open) setPendingHref(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Ai modificări nesalvate</AlertDialogTitle>
            <AlertDialogDescription>
              {technicianSignature || beneficiarySignature
                ? "Semnăturile nu sunt salvate prin «Salvează ciorna». Rămâi pe fișă și finalizează semnarea pentru a le salva pe server."
                : "Salvează ciorna pentru a păstra modificările înainte de a părăsi fișa."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Rămân pe fișă</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const href = pendingHref;
                setDirty(false);
                setPendingHref(null);
                if (href) router.push(href);
              }}
            >
              Părăsesc fără salvare
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

export function InstallationCompletionForm({
  workId,
  expectedVersion,
  onComplete,
}: {
  workId: string;
  onComplete: () => Promise<void>;
  expectedVersion?: string | null;
}) {
  const { userData } = useAuth();
  const [observations, setObservations] = useState("");
  const [beneficiaryName, setBeneficiaryName] = useState("");
  const [technicianSignature, setTechnicianSignature] = useState("");
  const [beneficiarySignature, setBeneficiarySignature] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<InstallationCommandFailure | null>(null);
  return (
    <section className="space-y-5">
      <h2 className="text-lg font-semibold">
        Proces-verbal de terminare a tichetului
      </h2>
      <fieldset disabled={busy} className="space-y-5">
        <FormSection
          title="Observații finale"
          description="Detalii opționale pentru predarea tichetului către beneficiar."
        >
          <Label htmlFor="completion-observations">Observații finale</Label>
          <Textarea
            className="min-h-[140px] resize-y"
            id="completion-observations"
            maxLength={6000}
            value={observations}
            onChange={(e) => setObservations(e.target.value)}
          />
        </FormSection>
        <FormSection
          title="Semnături"
          description="Procesul-verbal finalizează tichetul după semnarea de către tehnician și beneficiar."
        >
          <Label htmlFor="completion-beneficiary">
            Numele beneficiarului *
          </Label>
          <Input
            id="completion-beneficiary"
            maxLength={200}
            value={beneficiaryName}
            onChange={(e) => setBeneficiaryName(e.target.value)}
          />
          <div className="grid gap-4 xl:grid-cols-2 [&>div]:min-w-0 [&_[class*=justify-between]]:flex-wrap [&_[class*=justify-between]]:gap-2">
            <SignaturePad
              title="Semnătura beneficiarului"
              onClear={() => setBeneficiarySignature("")}
              onSave={setBeneficiarySignature}
              existingSignature={beneficiarySignature}
            />
            <SignaturePad
              title={`Semnătura tehnicianului — ${userData?.displayName}`}
              onClear={() => setTechnicianSignature("")}
              onSave={setTechnicianSignature}
              existingSignature={technicianSignature}
            />
          </div>
        </FormSection>
        <Button
          disabled={
            busy ||
            !technicianSignature ||
            !beneficiarySignature ||
            !beneficiaryName.trim()
          }
          onClick={async () => {
            setBusy(true);
            setError("");
            setReport(null);
            try {
              await installationRequest(installationApi(workId), {
                action: "complete",
                observations,
                signatures: {
                  beneficiaryName,
                  technicianSignature,
                  beneficiarySignature,
                },
              });
              await onComplete();
            } catch (e) {
              const message = e instanceof Error ? e.message : "Emiterea a eșuat.";
              setError(message);
              setReport(installationCommandFailure({
                action: "complete",
                workId,
                requestIdIncluded: false,
                message,
              }));
            } finally {
              setBusy(false);
            }
          }}
        >
          Semnează și finalizează tichetul
        </Button>
        <RemoteSignatureRequest workId={workId} kind="completion" disabled={busy} contentKey={observations} prepare={async () => ({ technicianSignature, observations, expectedVersion: expectedVersion || undefined })} />

      </fieldset>
      <InstallationCommandError error={error} report={report} />
    </section>
  );
}

function InstallationCommandError({
  error,
  report,
}: {
  error: string;
  report: InstallationCommandFailure | null;
}) {
  if (!error) return null;
  return (
    <div className="space-y-2">
      <p role="alert" className="text-red-700">
        {error}
      </p>
      {report && <InstallationCommandReport report={report} />}
    </div>
  );
}

function InstallationCommandReport({ report }: { report: InstallationCommandFailure }) {
  const text = formatInstallationCommandReport(report);
  const [status, setStatus] = useState("");
  const [canShare, setCanShare] = useState(false);
  useEffect(() => {
    setStatus("");
    setCanShare(typeof navigator.share === "function");
  }, [report.reference, report.at]);
  return (
    <div className="space-y-2 text-sm text-muted-foreground">
      <pre data-testid="installation-error-report" className="whitespace-pre-wrap break-words font-sans">{text}</pre>
      <div className="flex flex-wrap gap-2">
        {canShare && (
          <Button type="button" variant="outline" onClick={() => void shareReport(text, setStatus)}>
            Trimite detaliile erorii
          </Button>
        )}
        <Button type="button" variant="outline" onClick={() => void copyReport(text, setStatus)}>
          Copiază detaliile
        </Button>
      </div>
      {status && <p>{status}</p>}
    </div>
  );
}

async function copyReport(text: string, setStatus: (value: string) => void) {
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      document.body.appendChild(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      if (!copied) throw new Error("copy failed");
    }
    setStatus("Detalii copiate.");
  } catch {
    setStatus("Nu am putut copia detaliile. Încearcă din nou.");
  }
}

async function shareReport(text: string, setStatus: (value: string) => void) {
  try {
    await navigator.share({ title: "FOM — Detalii eroare", text });
  } catch {
    setStatus("Distribuirea nu a putut fi deschisă. Poți copia detaliile.");
  }
}

async function compressPhoto(file: File): Promise<File> {
  if (!file.type.startsWith("image/"))
    throw new Error("Selectați o fotografie.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 1200 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Fotografia nu poate fi procesată.");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.8),
    );
    if (!blob) throw new Error("Fotografia nu poate fi comprimată.");
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", {
      type: "image/jpeg",
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function FormSection({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">{title}</CardTitle>
        <p className="text-sm text-muted-foreground">{description}</p>
      </CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
    </Card>
  );
}
function ReadField({ title, value }: { title: string; value?: string }) {
  return (
    <div>
      <p className="mb-2 text-sm font-medium text-muted-foreground">{title}</p>
      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
        {value || "Nespecificat"}
      </p>
    </div>
  );
}
function PhotoGallery({
  workId,
  sheet,
  editable,
  busy,
  run,
  onSheet,
}: {
  workId: string;
  sheet: InstallationSheet;
  editable: boolean;
  busy: boolean;
  run: (
    fn: () => Promise<void>,
    context: { action: string; requestIdIncluded: boolean },
  ) => Promise<void>;
  onSheet: (sheet: InstallationSheet) => void;
}) {
  const [opened, setOpened] = useState<InstallationSheet["photos"][number] | null>(null);
  const photoUrl = (photoId: string) =>
    `${installationApi(workId)}/photos?sheetId=${encodeURIComponent(sheet.id)}&photoId=${encodeURIComponent(photoId)}`;
  return sheet.photos.length ? (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {sheet.photos.map((p) => (
        <div key={p.id} className="overflow-hidden rounded-lg border">
          <button
            type="button"
            className="block w-full cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`Mărește fotografia ${p.name}`}
            onClick={() => setOpened(p)}
          >
            <img className="aspect-video w-full object-cover" alt={p.name} src={photoUrl(p.id)} />
          </button>
          <div className="p-2">
            <p className="truncate text-xs text-muted-foreground">{p.name}</p>
            {editable && (
              <Button
                className="mt-2 w-full"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const result = await installationRequest(
                      `${installationApi(workId)}/photos`,
                      { sheetId: sheet.id, photoId: p.id },
                      "DELETE",
                    );
                    onSheet(result.sheet);
                  }, { action: "deletePhoto", requestIdIncluded: false })
                }
              >
                Șterge fotografia
              </Button>
            )}
          </div>
        </div>
      ))}
      <Dialog open={!!opened} onOpenChange={(open) => !open && setOpened(null)}>
        <DialogContent className="max-h-[95vh] max-w-5xl overflow-auto">
          <DialogTitle className="truncate pr-8 text-sm font-medium">{opened?.name}</DialogTitle>
          <DialogDescription className="sr-only">Fotografie din fișa de montaj, mărită.</DialogDescription>
          {opened && (
            <>
              <img
                className="mx-auto max-h-[78vh] max-w-full rounded-lg object-contain"
                alt={opened.name}
                src={photoUrl(opened.id)}
              />
              <div className="flex flex-wrap justify-center gap-2">
                <ShareImageButton url={photoUrl(opened.id)} fileName={opened.name} shareTitle={opened.name} />
                <Button asChild variant="outline" size="sm">
                  <a href={photoUrl(opened.id)} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="mr-2 h-4 w-4" />
                    Deschide în tab nou
                  </a>
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  ) : (
    <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
      Nicio fotografie atașată.
    </p>
  );
}

function InstallationDeferredSignatures({
  workId,
  sheet,
  onSheet,
  onRefresh,
}: {
  workId: string;
  sheet: InstallationSheet;
  onSheet: (sheet: InstallationSheet) => void;
  onRefresh: () => Promise<void>;
}) {
  const { userData } = useAuth();
  const [beneficiaryName, setName] = useState("");
  const [technicianSignature, setTechnician] = useState("");
  const [beneficiarySignature, setBeneficiary] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<InstallationCommandFailure | null>(null);
  const requestId = useRef<string | null>(null);
  return (
    <FormSection
      title="Semnare ulterioară"
      description="Tichetele sunt înghețate. Semnezi în nume propriu, împreună cu beneficiarul."
    >
      <fieldset disabled={busy} className="space-y-4">
        <Label htmlFor="deferred-beneficiary">Numele beneficiarului *</Label>
        <Input
          id="deferred-beneficiary"
          maxLength={200}
          value={beneficiaryName}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="grid gap-4 xl:grid-cols-2 [&>div]:min-w-0 [&_[class*=justify-between]]:flex-wrap [&_[class*=justify-between]]:gap-2">
          <SignaturePad
            title="Semnătura beneficiarului"
            existingSignature={beneficiarySignature}
            onSave={setBeneficiary}
            onClear={() => setBeneficiary("")}
          />
          <SignaturePad
            title={`Semnătura tehnicianului — ${userData?.displayName}`}
            existingSignature={technicianSignature}
            onSave={setTechnician}
            onClear={() => setTechnician("")}
          />
        </div>
        <Button
          disabled={
            busy ||
            !beneficiaryName.trim() ||
            !technicianSignature ||
            !beneficiarySignature
          }
          onClick={async () => {
            setBusy(true);
            setError("");
            setReport(null);
            requestId.current ||= commandId();
            try {
              const result = await installationRequest(
                installationApi(workId),
                {
                  action: "sign",
                  sheetId: sheet.id,
                  revision: sheet.revision,
                  requestId: requestId.current,
                  signatures: {
                    beneficiaryName,
                    technicianSignature,
                    beneficiarySignature,
                  },
                },
              );
              onSheet(result.sheet);
              await onRefresh();
            } catch (e) {
              const message = e instanceof Error ? e.message : "Semnarea a eșuat.";
              setError(message);
              setReport(installationCommandFailure({
                action: "sign",
                workId,
                sheetId: sheet.id,
                revision: sheet.revision,
                state: sheet.state,
                requestIdIncluded: !!requestId.current,
                message,
              }));
            } finally {
              setBusy(false);
            }
          }}
        >
          Semnează fișa zilei
        </Button>
        <RemoteSignatureRequest workId={workId} kind="sheet" sheetId={sheet.id} disabled={busy} contentKey={String(sheet.revision)} prepare={async () => ({ technicianSignature, expectedVersion: sheet.revision })} />

      </fieldset>
      <InstallationCommandError error={error} report={report} />
    </FormSection>
  );
}
