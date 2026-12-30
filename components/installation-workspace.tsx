"use client";
import { RemoteSignatureRequest } from "./remote-signatures/request";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import { ticketExitHref, withTicketOrigin } from "@/lib/navigation/ticket-origin";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { QRCodeScanner } from "@/components/qr-code-scanner";
import { Archive, ArrowLeft, FileText, Lock, Pencil, RefreshCw, Trash2, X } from "lucide-react";
import { InstallationHeaderAction } from "./installation/header-action";
import type { InstallationWorkspaceResponse } from "@/lib/installations/archive";
import { DashboardShell } from "@/components/dashboard-shell";
import { DashboardHeader } from "@/components/dashboard-header";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel } from "@/components/ui/alert-dialog";
import { toast } from "@/hooks/use-toast";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { useTicketVersion } from "@/hooks/use-ticket-version";
import {
  installationApi,
  installationRequest,
} from "@/lib/installations/client";
import type {
  InstallationListResponse,
  InstallationSheet,
} from "@/types/installation";
import {
  InstallationSummary,
  InstallationContext,
  InstallationEquipmentList,
  InstallationHistory,
  InstallationDocuments,
} from "./installation/overview";
import {
  InstallationSheetForm,
  InstallationCompletionForm,
} from "./installation/forms";
import { InstallationTeam } from "./installation/team";
import { InstallationComments } from "./installation/comments";
import { sheetParticipants } from "@/lib/installations/team";
import { pageUrl, StatusBadge, dateLabel, pdf } from "./installation/shared";

export function InstallationWorkspace({
  workId,
  equipmentId,
  sheetId,
  compact = false,
  complete = false,
  ticketDetails,
  managementDocuments,
  pickupAction,
  managementBusy = false,
  managementVersion = 0,
  onEdit,
}: {
  workId: string;
  equipmentId?: string;
  sheetId?: string;
  compact?: boolean;
  complete?: boolean;
  ticketDetails?: ReactNode;
  managementDocuments?: ReactNode;
  pickupAction?: (blockedReason?: string, currentWork?: InstallationListResponse["work"], eligibility?: NonNullable<InstallationListResponse["managementActions"]>["pickup"]) => ReactNode;
  managementBusy?: boolean;
  managementVersion?: number;
  onEdit?: () => void;
}) {
  const { userData } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const source = search.get("from");
  const originHref = (href: string) => withTicketOrigin(href, source);
  const requestedTab = search.get("tab");
  const tab = complete
    ? "documents"
    : ["equipment", "sheets", "documents"].includes(requestedTab || "")
      ? requestedTab!
      : "equipment";
  const [data, setData] = useState<InstallationWorkspaceResponse | null>(null);
  const [history, setHistory] = useState<InstallationSheet[]>([]);
  const [selected, setSelected] = useState<InstallationSheet | null>(null);
  const [error, setError] = useState("");
  const startErrorRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<"cancel" | "delete" | "archive" | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [actionError, setActionError] = useState("");
  const [terminating, setTerminating] = useState(false);
  const terminationPending = useRef(false);
  const [scanEquipmentId, setScanEquipmentId] = useState<string>();
  const autoScanOpened = useRef("");
  const [filter, setFilter] = useState<string>();
  const scanRequest = useRef<string | null>(null);
  const scanningRequest = useRef(false);
  // The phones and the colleagues save on the server: `liveVersion` changes, and the page reads itself again.
  const liveVersion = useTicketVersion(workId);
  const latestVersion = useRef(liveVersion);
  latestVersion.current = liveVersion;
  const shownVersion = useRef<string | undefined>(undefined);
  const loads = useRef(0);
  const load = useCallback(async () => {
    const request = ++loads.current;
    const version = latestVersion.current;
    const result: InstallationWorkspaceResponse = await installationRequest(
      installationApi(workId),
    );
    // A newer read is on its way: it brings this too.
    if (request !== loads.current) return;
    setHistory(result.sheets);
    const activeId =
      sheetId ||
      (equipmentId
        ? result.work.installation.activeSheetByEquipment[equipmentId] ||
          result.work.installation.awaitingSheetByEquipment?.[equipmentId]
        : undefined);
    if (activeId) {
      const selection: InstallationListResponse = await installationRequest(
        `${installationApi(workId)}?sheetId=${encodeURIComponent(activeId)}`,
      );
      if (request !== loads.current) return;
      const found = selection.sheets[0];
      const needsQr =
        !sheetId &&
        equipmentId &&
        result.canStart &&
        found?.state === "draft" &&
        !sheetParticipants(found).some(
          (p) => p.uid === userData?.uid && p.active,
        );
      setSelected(needsQr ? null : found || null);
      if (!selection.sheets.length)
        throw new Error("Fișa solicitată nu este disponibilă.");
    } else setSelected(null);
    setData(result);
    if (version) shownVersion.current = version;
  }, [workId, sheetId, equipmentId, userData?.uid]);
  useEffect(() => {
    setData(null);
    setSelected(null);
    setScanEquipmentId(undefined);
    setError("");
    scanRequest.current = null;
    autoScanOpened.current = "";
    void load().catch((e) => setError(e.message));
  }, [load, managementVersion]);
  // Nothing is cleared, and nothing is read while something is being done or filled in on the page.
  const occupied = !data || busy || terminating || managementBusy || Boolean(confirmation) || Boolean(scanEquipmentId) || Boolean(selected && selected.state !== "closed");
  const [liveAttempt, setLiveAttempt] = useState(0);
  useEffect(() => {
    if (!liveVersion) return;
    // The first one seen is not newer than what the page is reading for the first time.
    shownVersion.current ??= liveVersion;
    if (occupied || shownVersion.current === liveVersion) return;
    let retry: ReturnType<typeof setTimeout> | undefined;
    load().then(() => setLiveAttempt(0), () => {
      if (liveAttempt < 5) retry = setTimeout(() => setLiveAttempt(liveAttempt + 1), 10_000);
    });
    return () => clearTimeout(retry);
  }, [liveVersion, occupied, load, liveAttempt]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Operația a eșuat.");
    } finally {
      setBusy(false);
    }
  }
  function chooseTab(value: string) {
    const query = new URLSearchParams(search.toString());
    query.set("tab", value);
    query.delete("complete");
    router.replace(`${pathname}?${query}`, { scroll: false });
  }
  function beginEquipment(id: string) {
    const activeId = data?.work.installation.activeSheetByEquipment[id];
    if (
      activeId &&
      (!data?.canStart || data?.currentSession?.sheetId === activeId)
    ) {
      router.push(
        originHref(`${pageUrl(workId)}?tab=sheets&sheetId=${encodeURIComponent(activeId)}`),
      );
      return;
    }
    if (data?.currentSession?.role === "principal") {
      setError(
        "Ai o fișă în lucru ca principal. Oprește lucrul pe aceasta înainte de a începe alta.",
      );
      requestAnimationFrame(() => startErrorRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }));
      return;
    }
    scanRequest.current = null;
    setError("");
    setScanEquipmentId(id);
  }
  useEffect(() => {
    if (
      !data ||
      !equipmentId ||
      selected ||
      !data.canStart ||
      data.work.installation.closedReason ||
      data.work.installation.equipmentStatus[equipmentId] === "done" ||
      data.work.installation.awaitingSheetByEquipment?.[equipmentId]
    )
      return;
    const key = `${workId}:${equipmentId}`;
    if (autoScanOpened.current === key) return;
    autoScanOpened.current = key;
    beginEquipment(equipmentId);
  }, [data, equipmentId, selected, workId]);
  async function scan(qrRaw: string) {
    if (scanningRequest.current || !scanEquipmentId)
      throw new Error("Verificarea este deja în curs.");
    scanningRequest.current = true;
    scanRequest.current ||= crypto.randomUUID();
    setBusy(true);
    try {
      const result = await installationRequest(installationApi(workId), {
        action: "start",
        equipmentId: scanEquipmentId,
        qrRaw,
        requestId: scanRequest.current,
      });
      setScanEquipmentId(undefined);
      router.push(
        originHref(`${pageUrl(workId)}?tab=sheets&sheetId=${encodeURIComponent(result.sheet.id)}`),
      );
    } finally {
      scanningRequest.current = false;
      setBusy(false);
    }
  }
  const manager = ["admin", "dispecer"].includes(userData?.role || "");
  const meta = data?.work.installation;
  const canceled = Boolean(data?.work.anulat || data?.work.statusLucrare === "Anulat");
  const inactive = Boolean(canceled || meta?.closedReason || ["Arhivată", "Finalizat", "Anulat"].includes(data?.work.statusLucrare || ""));
  async function terminate() {
    if (!confirmation || terminationPending.current || (confirmation === "cancel" && !cancelReason.trim())) return;
    terminationPending.current = true;
    setTerminating(true);
    setActionError("");
    try {
      await installationRequest(installationApi(workId), {
        action: confirmation,
        ...(confirmation === "cancel" ? { reason: cancelReason.trim() } : {}),
      });
      toast({ title: confirmation === "archive" ? "Tichet arhivat" : confirmation === "cancel" ? "Tichet anulat" : "Tichet șters", description: confirmation === "archive" ? "Tichetul a fost mutat în Arhivate." : confirmation === "cancel" ? "Tichetul a fost anulat și arhivat." : "Tichetul a fost șters cu succes." });
      setConfirmation(null);
      router.push(ticketExitHref(source, confirmation !== "delete" ? `/dashboard/arhivate/${workId}` : "/dashboard/lucrari"));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Operația a eșuat.");
    } finally {
      terminationPending.current = false;
      setTerminating(false);
    }
  }
  const technician = userData?.role === "tehnician";
  const scanEquipment = meta?.equipment.find((e) => e.id === scanEquipmentId);
  const equipment = meta?.equipment.find(
    (e) => e.id === (selected?.equipmentId || equipmentId),
  );
  const allDone =
    !!data?.work.equipmentIds.length &&
    data.work.equipmentIds.every((id) => meta?.equipmentStatus[id] === "done");
  const canComplete =
    data?.canStart &&
    allDone &&
    !Object.keys(meta?.activeSheetByEquipment || {}).length &&
    !Object.keys(meta?.awaitingSheetByEquipment || {}).length &&
    !meta?.closedReason &&
    !data?.completion;
  const pendingReason = busy || terminating || managementBusy ? "O operație este în curs. Așteaptă finalizarea." : "";
  const pvReason = pendingReason || (!data?.completion ? "PV-ul final nu este încă semnat." : "");
  const cancelUnavailableReason = pendingReason || (data?.work.statusLucrare === "Arhivată" ? "Tichetul este deja arhivat." : "");
  const archiveReasons = pendingReason ? [pendingReason] : data?.managementActions?.archiveReasons || ["Se verifică regulile de arhivare. Reîncarcă datele."];
  const editReason = pendingReason || (inactive ? "Instalarea este închisă; editarea este blocată." : "");
  const refreshReason = pendingReason || (!inactive && selected?.state === "draft" ? "Închide fișa deschisă înainte de reîncărcare, pentru a păstra datele introduse." : "");
  const content = (
    <div className="space-y-5 pb-6">
      <DashboardHeader
        heading={
          <span className="flex flex-wrap items-center gap-3">
            <span>Instalare {data?.work.nrLucrare || ""}</span>
            {data && <StatusBadge status={canceled ? "Anulat" : data.work.statusLucrare} />}
          </span>
        }
        text={
          data
            ? `${data.work.client} · ${data.work.locatie}`
            : "Se încarcă datele tichetului…"
        }
      >
        <Button asChild variant="outline">
          <Link
            href={
              compact ? ticketExitHref(source) : originHref(`/dashboard/lucrari/${workId}`)
            }
          >
            <ArrowLeft className="mr-2 h-4 w-4" />
            {compact ? (source === "dashboard" ? "Înapoi la Dashboard" : "Înapoi la tichete") : "Înapoi la tichet"}
          </Link>
        </Button>
        {manager && data && !canceled && (
          <InstallationHeaderAction label="Anulează" reason={cancelUnavailableReason}>
            <Button variant="destructive" disabled={Boolean(cancelUnavailableReason)} onClick={() => { setActionError(""); setConfirmation("cancel"); }}>
              <X className="mr-2 h-4 w-4" /> Anulează
            </Button>
          </InstallationHeaderAction>
        )}
        {manager && data && (
          <>
            <InstallationHeaderAction label="Descarcă PV" reason={pvReason}>
              <Button disabled={Boolean(pvReason)} onClick={() => void run(async () => { if (data.completion) await pdf(data.completion.documentSnapshot, workId); })}>
                <FileText className="mr-2 h-4 w-4" /> Descarcă PV
              </Button>
            </InstallationHeaderAction>
            <InstallationHeaderAction label="Arhivează" reason={archiveReasons}>
              <Button variant="outline" disabled={archiveReasons.length > 0} onClick={() => { setActionError(""); setConfirmation("archive"); }}>
                <Archive className="mr-2 h-4 w-4" /> Arhivează
              </Button>
            </InstallationHeaderAction>
            {pickupAction?.(pendingReason, data.work, data.managementActions?.pickup)}
            <InstallationHeaderAction label="Editează" reason={editReason}>
              {editReason ? (
                <Button variant="outline" size="icon" aria-label="Editează" disabled><Lock className="h-4 w-4" /></Button>
              ) : onEdit ? (
                <Button variant="outline" size="icon" aria-label="Editează" onClick={onEdit}><Pencil className="h-4 w-4" /></Button>
              ) : (
                <Button asChild variant="outline" size="icon" aria-label="Editează"><Link href={originHref(`/dashboard/lucrari/${workId}?edit=1`)}><Pencil className="h-4 w-4" /></Link></Button>
              )}
            </InstallationHeaderAction>
          </>
        )}
        {userData?.role === "admin" && data && (
          <InstallationHeaderAction label="Șterge tichetul" reason={pendingReason}>
            <Button variant="destructive" size="icon" aria-label="Șterge tichetul" disabled={Boolean(pendingReason)} onClick={() => { setActionError(""); setConfirmation("delete"); }}>
              <Trash2 className="h-4 w-4" />
            </Button>
          </InstallationHeaderAction>
        )}
        <InstallationHeaderAction label="Reîncarcă datele" reason={refreshReason}>
          <Button variant="outline" size="icon" aria-label="Reîncarcă datele" disabled={Boolean(refreshReason)} onClick={() => void run(load)}>
            <RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} />
          </Button>
        </InstallationHeaderAction>
      </DashboardHeader>
      {manager && data?.managementActions?.pickup && !data.managementActions.pickup.eligible && !inactive && Boolean(data.work.tehnicieni?.length) && (
        <p className="text-sm text-muted-foreground" role="status">
          {data.managementActions.pickup.reason}
        </p>
      )}
      <AlertDialog open={confirmation !== null} onOpenChange={(open) => { if (!open && !terminationPending.current) { setConfirmation(null); setActionError(""); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmation === "archive" ? "Arhivează tichetul" : confirmation === "cancel" ? "Anulează tichetul" : "Șterge tichetul"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmation === "archive" ? "Tichetul va fi mutat în Arhivate. Fișele și documentele semnate rămân păstrate." : confirmation === "cancel" ? "Introduceți motivul anulării. Tichetul va fi anulat și arhivat, iar sesiunile active vor fi oprite." : "Sigur doriți să ștergeți acest tichet? Sesiunile active vor fi eliberate. Fișele și fișierele asociate rămân păstrate."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirmation === "cancel" && <div className="space-y-2">
            <Label htmlFor="installation-cancel-reason">Motiv anulare</Label>
            <Textarea id="installation-cancel-reason" value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} disabled={terminating} maxLength={10000} rows={4} />
          </div>}
          {actionError && <p role="alert" className="text-sm text-red-700">{actionError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={terminating}>Renunță</AlertDialogCancel>
            <Button variant={confirmation === "archive" ? "default" : "destructive"} disabled={terminating || (confirmation === "cancel" && !cancelReason.trim())} onClick={() => void terminate()}>
              {terminating ? "Se procesează..." : confirmation === "archive" ? "Arhivează" : confirmation === "cancel" ? "Anulează" : "Șterge"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {canceled && <div role="status" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
        <strong>Tichet anulat</strong>{data?.work.motivAnulare && <p>Motiv anulare: {data.work.motivAnulare}</p>}
        {data?.work.anulatDe && <p>Anulat de: {data.work.anulatDe}</p>}
      </div>}
      {scanEquipment && data && (
        <QRCodeScanner
          key={scanEquipment.id}
          open={Boolean(scanEquipmentId)}
          onOpenChange={(open) => {
            if (!open && !scanningRequest.current)
              setScanEquipmentId(undefined);
          }}
          hideTrigger
          expectedEquipmentCode={scanEquipment.code}
          expectedClientName={data.work.client}
          expectedLocationName={data.work.locatie}
          onValidateRaw={scan}
        />
      )}
      {error && (
        <div
          ref={startErrorRef}
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"
        >
          {error}
          {data?.currentSession?.role === "principal" && (
            <Button variant="outline" className="mt-3 block" onClick={() => router.push(originHref(`${pageUrl(data.currentSession!.workId)}?tab=sheets&sheetId=${encodeURIComponent(data.currentSession!.sheetId)}`))}>
              Deschide fișa în lucru
            </Button>
          )}
        </div>
      )}
      {!data ? (
        error ? (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void run(load)}
          >
            Reîncarcă
          </Button>
        ) : (
          <div aria-label="Se încarcă instalarea" className="space-y-4">
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              {[1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className="h-28" />
              ))}
            </div>
            <Skeleton className="h-64" />
          </div>
        )
      ) : (
        <>
          {!compact && selected ? (
            <>
              <Button asChild variant="ghost" className="px-0">
                <Link href={originHref(pageUrl(workId) + "?tab=sheets")}>
                  <ArrowLeft className="mr-2 h-4 w-4" />
                  Înapoi la fișele zilnice
                </Link>
              </Button>
              {!technician && (
                <>
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-lg">
                        Fișă zilnică · {dateLabel(selected.workDate)}
                      </CardTitle>
                      <CardDescription>
                        {equipment?.name} · Model: {equipment?.model || "—"} ·
                        Cod: {equipment?.code || "—"}
                      </CardDescription>
                    </CardHeader>
                  </Card>
                  <InstallationTeam sheet={selected} />
                </>
              )}
              {technician && <InstallationTeam sheet={selected} compact />}
              {!inactive && !!selected.installationComments?.length && (
                <Card>
                  <CardHeader><CardTitle className="text-base">Cerințe de instalare / Comentarii</CardTitle></CardHeader>
                  <CardContent className="space-y-2">
                    {selected.installationComments.map((comment) => (
                      <p key={comment.id} className="whitespace-pre-wrap break-words text-sm">{comment.text}</p>
                    ))}
                  </CardContent>
                </Card>
              )}
              {data.canStart &&
                selected.state === "draft" &&
                !sheetParticipants(selected).some(
                  (p) => p.uid === userData?.uid && p.active,
                ) && (
                  <Button
                    variant="outline"
                    onClick={() => beginEquipment(selected.equipmentId)}
                  >
                    Alătură-te prin QR
                  </Button>
                )}
              <InstallationSheetForm
                key={selected.id}
                workId={workId}
                sheet={selected}
                readOnly={inactive}
                onSheet={setSelected}
                onStopped={() => {
                  router.replace(originHref(pageUrl(workId) + "?tab=sheets"));
                }}
                onRefresh={async () => {
                  const refreshed: InstallationListResponse =
                    await installationRequest(installationApi(workId));
                  setData(refreshed);
                  setHistory(refreshed.sheets);
                }}
              />
              {selected.state === "closed" && canComplete && (
                <Button
                  onClick={() =>
                    router.push(originHref(pageUrl(workId) + "?tab=documents&complete=1"))
                  }
                >
                  Proces-verbal de terminare
                </Button>
              )}
            </>
          ) : (
            <>
              {ticketDetails}
              {manager && managementDocuments ? (
                <div className="grid min-w-0 items-start gap-5 xl:grid-cols-2">
                  <InstallationSummary data={data} statsColumns={2} />
                  <div className="min-w-0">{managementDocuments}</div>
                </div>
              ) : (
                <InstallationSummary data={data} hideStats={technician} />
              )}
              {!ticketDetails && <InstallationContext data={data} />}
              {!ticketDetails && manager && !equipmentId && (
                <Card>
                  <CardContent className="pt-6">
                    <InstallationComments key={workId} workId={workId} canAppend={!inactive} />
                  </CardContent>
                </Card>
              )}
              <Tabs value={tab} onValueChange={chooseTab} className="space-y-5">
                <TabsList className="grid h-auto w-full grid-cols-3 p-1 sm:w-fit">
                  <TabsTrigger value="equipment" className="px-2 py-2 sm:px-6">
                    Echipamente
                  </TabsTrigger>
                  <TabsTrigger value="sheets" className="px-2 py-2 sm:px-6">
                    Fișe zilnice
                  </TabsTrigger>
                  <TabsTrigger value="documents" className="px-2 py-2 sm:px-6">
                    Documente
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="equipment" className="space-y-4">
                  <InstallationEquipmentList
                    data={data}
                    workId={workId}
                    onStart={beginEquipment}
                    busy={busy}
                    onHistory={(id) => {
                      setFilter(id);
                      chooseTab("sheets");
                    }}
                  />
                </TabsContent>
                <TabsContent value="sheets">
                  <InstallationHistory
                    data={data}
                    history={history}
                    workId={workId}
                    busy={busy}
                    run={run}
                    filter={filter}
                    onClear={() => setFilter(undefined)}
                    onMore={async () => {
                      const result: InstallationListResponse =
                        await installationRequest(
                          `${installationApi(workId)}?cursor=${encodeURIComponent(data.nextCursor!)}`,
                        );
                      setHistory((previous) => [
                        ...previous,
                        ...result.sheets.filter(
                          (s) => !previous.some((old) => old.id === s.id),
                        ),
                      ]);
                      setData((previous) =>
                        previous
                          ? { ...previous, nextCursor: result.nextCursor }
                          : previous,
                      );
                    }}
                  />
                </TabsContent>
                <TabsContent value="documents" className="space-y-4">
                  <InstallationDocuments
                    data={data}
                    workId={workId}
                    manager={manager && !inactive}
                    busy={busy}
                    run={run}
                    onContinue={async () => {
                      await installationRequest(installationApi(workId), {
                        action: "continue",
                      });
                      await load();
                    }}
                    onComplete={() =>
                      router.push(originHref(pageUrl(workId) + "?tab=documents&complete=1"))
                    }
                  />
                  <RemoteSignatureRequest workId={workId} kind="completion" manageOnly prepare={async () => ({ technicianSignature: "" })} />
                  {complete && canComplete && (
                    <InstallationCompletionForm
                      expectedVersion={data.work.mobileVersion}
                      workId={workId}
                      onComplete={async () => {
                        if (source === "dashboard") router.push(ticketExitHref(source));
                        else await load();
                      }}
                    />
                  )}
                </TabsContent>
              </Tabs>
            </>
          )}
        </>
      )}
    </div>
  );
  return compact ? content : <DashboardShell>{content}</DashboardShell>;
}
