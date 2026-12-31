"use client"
import { loadDocumentClientSnapshot } from "@/lib/work-documents/load-document-client"
import { withDocumentClientSnapshot, type DocumentClientSnapshot } from "@/lib/work-documents/document-client-snapshot"

import { workArrayUnion as arrayUnion } from "@/lib/installations/management-client"
import { useEffect, useMemo, useState } from "react"
import { ProductTableForm, type ProductItem } from "@/components/product-table-form"
import { updateLucrare, getLucrareById, getClientById, addUserLogEntry } from "@/lib/firebase/firestore"
import { useAuth } from "@/contexts/AuthContext"
import { toast } from "@/hooks/use-toast"
import { useTargetValue } from "@/hooks/use-settings"
import { generateDevizPdf, devizPdfFileName, type OfferPdfInput } from "@/lib/utils/offer-pdf"
import { buildAutoDevizProducts } from "@/lib/deviz/auto-deviz"
import { inferOfferVersionAdjustmentPercent } from "@/lib/work-documents/offer-pdf-input"
import { commercialNumber, savedVersionNumber, ticketNumber, versionOnScreen } from "@/lib/work-documents/document-number"
import { loadWorkDocumentRecipient } from "@/lib/work-documents/recipient"
import { DEFAULT_OFFER_VAT_PERCENT, getDefaultOfferVatPercent } from "@/lib/settings/offer-vat"
import {
  blobToBase64,
  discountPercent,
  editorProducts,
  triggerBlobDownload,
  formatPreparedDate,
  resolveRecipientEmailForLocation,
} from "@/lib/work-documents/shared"
import { DocumentEditorWindow, DocumentRecipient, DocumentTotals } from "./document-editor-window"
import { useDocumentDraft } from "./use-document-draft"
import { useDocumentSends } from "./document-sends"

interface DevizEditorDialogProps {
  lucrareId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  initialProducts?: ProductItem[]
  presetLocationLabel?: string
}

type DevizVersion = {
  clientSnapshot?: DocumentClientSnapshot
  savedAt: string
  savedBy?: string
  total: number
  products: ProductItem[]
}

/** What can be changed in the deviz. Until it has rows of its own, it shows those calculated from the report. */
interface DevizContent {
  products: ProductItem[] | null
  adjustmentInput: string
}

/** The rows as the document prints them. */
const printedRows = (rows?: ProductItem[]) =>
  JSON.stringify((rows || []).map((row) => [row.name, Number(row.quantity) || 0, Number(row.price) || 0]))

export function DevizEditorDialog({
  lucrareId,
  open,
  onOpenChange,
  initialProducts = [],
  presetLocationLabel,
}: DevizEditorDialogProps) {
  const { userData } = useAuth()
  const draft = useDocumentDraft<DevizContent>("deviz", lucrareId, { products: null, adjustmentInput: "0" })
  const { adjustmentInput } = draft.content
  const adjustmentPercent = discountPercent(adjustmentInput)
  const [autoWork, setAutoWork] = useState<any>(null)
  const [versions, setVersions] = useState<DevizVersion[]>([])
  const [loading, setLoading] = useState(true)
  // After the ticket: an e-mail is shown at one of its versions.
  const sent = useDocumentSends("deviz", lucrareId, open && !loading)
  const [saving, setSaving] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [downloadingVersionIndex, setDownloadingVersionIndex] = useState<number | null>(null)
  const [isPickedUp, setIsPickedUp] = useState(true)
  const [currentWork, setCurrentWork] = useState<any>(null)
  const [clientData, setClientData] = useState<any>(null)
  const [vatPercent, setVatPercent] = useState<number>(DEFAULT_OFFER_VAT_PERCENT)
  const [lastEmailDebug, setLastEmailDebug] = useState<any>(null)
  const { value: devizBaseVisitPriceSetting } = useTargetValue<number>("deviz.baseVisitPrice")
  const { value: devizLaborHourlyPriceSetting } = useTargetValue<number>("deviz.laborHourlyPrice")
  const { value: devizIncludedMinutesSetting } = useTargetValue<number>("deviz.includedMinutes")
  const { value: devizLaborBillingStepMinutesSetting } = useTargetValue<number>("deviz.laborBillingStepMinutes")

  // A ticket without a saved deviz starts from its report and the prices in Setări, which may arrive later.
  const autoDeviz = useMemo(() => autoWork ? buildAutoDevizProducts({
    reportProducts: Array.isArray(autoWork.raportSnapshot?.products)
      ? autoWork.raportSnapshot.products
      : Array.isArray(autoWork.products)
        ? autoWork.products
        : [],
    durationText: autoWork.raportSnapshot?.durataInterventie || autoWork.durataInterventie,
    arrivalAt: autoWork.timpSosire,
    departureAt: autoWork.raportSnapshot?.timpPlecare || autoWork.timpPlecare,
    techniciansCount: Array.isArray(autoWork.tehnicieni) ? autoWork.tehnicieni.length : 0,
    baseVisitPrice: devizBaseVisitPriceSetting,
    laborHourlyPrice: devizLaborHourlyPriceSetting,
    includedMinutes: devizIncludedMinutesSetting,
    laborBillingStepMinutes: devizLaborBillingStepMinutesSetting,
  }) : null, [
    autoWork,
    devizBaseVisitPriceSetting,
    devizLaborHourlyPriceSetting,
    devizIncludedMinutesSetting,
    devizLaborBillingStepMinutesSetting,
  ])
  const products: ProductItem[] = draft.content.products ?? autoDeviz?.products ?? initialProducts
  const autoDevizBreakdown = autoDeviz?.breakdown

  const total = useMemo(() => products.reduce((sum, product) => sum + (Number(product.total) || 0), 0), [products])
  const discountedTotal = total * (1 - adjustmentPercent / 100)

  // Read once per opening. The page behind stays in use and keeps changing: reading again at each
  // of its changes would replace the rows that were not saved yet.
  useEffect(() => {
    if (!open) return
    let active = true

    const load = async () => {
      setClientData(null)
      const [current, vat] = await Promise.all([
        getLucrareById(lucrareId, { serverOnly: true }) as Promise<any>,
        getDefaultOfferVatPercent(),
      ])
      if (!active) return
      const savedProducts = editorProducts(current?.devizProducts)
      const savedVersions: DevizVersion[] = current?.devizVersions || []
      draft.read({
        products: savedProducts.length ? savedProducts : null,
        adjustmentInput: String(Number(current?.devizAdjustmentPercent) || 0),
      }, savedVersions.length)
      setAutoWork(savedProducts.length ? null : current || {})
      setCurrentWork(current)
      setVersions(savedVersions)
      setIsPickedUp(Boolean(current?.preluatDispecer))
      setVatPercent(vat)

      const clientId = current?.clientId || current?.clientInfo?.id
      const client = clientId
        ? await getClientById(String(clientId), { serverOnly: true }).catch(() => null)
        : null
      if (active) setClientData(client)
    }

    void load().catch(() => {
      if (active) toast({ title: "Eroare încărcare", description: "Nu s-au putut încărca datele actuale ale tichetului.", variant: "destructive" })
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => {
      active = false
      setLoading(true)
    }
  }, [open, lucrareId])

  const suggestedRecipient = useMemo(() => {
    try {
      return resolveRecipientEmailForLocation(clientData, currentWork)
    } catch {
      return null
    }
  }, [clientData, currentWork])

  // «Trimite deviz» sends the last saved version: what is on the screen has to be in it.
  const savedVersion = versions[versions.length - 1]
  const needsSave = draft.unsaved || !!savedVersion && (
    printedRows(products) !== printedRows(savedVersion.products)
    || Math.abs(discountedTotal - Number(savedVersion.total || 0)) >= 0.005
  )

  const handleSave = async () => {
    try {
      setSaving(true)
      const current = await getLucrareById(lucrareId, { serverOnly: true })
      if (!current) throw new Error("Tichetul nu mai este disponibil.")
      const clientSnapshot = await loadDocumentClientSnapshot(current)
      const version: DevizVersion = {
        clientSnapshot,
        savedAt: new Date().toISOString(),
        savedBy: userData?.displayName || userData?.email || "Unknown",
        total: discountedTotal,
        products,
      }
      const existingVersions = Array.isArray((current as any)?.devizVersions) ? (current as any).devizVersions : []
      const updatedVersions = [...existingVersions, version]

      await updateLucrare(lucrareId, {
        devizProducts: products,
        devizTotal: discountedTotal,
        devizVAT: Number(vatPercent) || 0,
        devizAdjustmentPercent: adjustmentPercent,
        devizVersions: arrayUnion(version) as any,
        devizClientSnapshot: clientSnapshot,
        devizConditions: [] as any,
      } as any)

      draft.store({ products, adjustmentInput }, updatedVersions.length)
      setVersions(updatedVersions)
      setAutoWork(null)
      toast({ title: "Deviz salvat", description: "Versiunea curentă a fost salvată." })
    } catch (error) {
      console.error("Eroare la salvarea devizului:", error)
      toast({ title: "Eroare", description: error instanceof Error ? error.message : "Nu s-a putut salva devizul.", variant: "destructive" })
    } finally {
      setSaving(false)
    }
  }

  const handleRestore = async (index: number) => {
    try {
      setSaving(true)
      const version = versions[index]
      if (!version) return
      await updateLucrare(lucrareId, {
        devizClientSnapshot: version.clientSnapshot || null,
        devizProducts: version.products,
        devizTotal: version.total,
      } as any)
      draft.store({ products: version.products })
      setAutoWork(null)
      toast({ title: "Versiune restaurată", description: "Pozițiile devizului au fost restaurate." })
    } catch (error) {
      console.error("Eroare la restaurarea devizului:", error)
      toast({ title: "Eroare", description: "Nu s-a putut restaura versiunea.", variant: "destructive" })
    } finally {
      setSaving(false)
    }
  }

  const buildPdfInput = (documentWork: any, documentProducts: ProductItem[], number: number): OfferPdfInput => ({
    id: String(lucrareId),
    numarRaport: ticketNumber(documentWork),
    offerNumber: number,
    client: documentWork?.client || "",
    attentionTo: documentWork?.persoanaContact || "",
    fromCompany: "NRG Access Systems SRL",
    products: documentProducts.map((product: any) => ({
      name: product?.name || "",
      quantity: Number(product?.quantity || 0),
      price: Number(product?.price || 0),
    })),
    offerVAT: Number(vatPercent) || 0,
    adjustmentPercent: Number(adjustmentPercent) || 0,
    equipmentName: String((documentWork as any)?.echipament || ""),
    locationName: String((documentWork as any)?.locatie || ""),
    preparedBy: String((documentWork as any)?.preluatDe || userData?.displayName || userData?.email || ""),
    preparedAt: formatPreparedDate(new Date()),
    beneficiar: {
      name: String((documentWork as any)?.client || (documentWork as any)?.clientInfo?.nume || ""),
      cui: String((documentWork as any)?.clientInfo?.cui || ""),
      reg: String((documentWork as any)?.clientInfo?.rc || ""),
      address: String((documentWork as any)?.clientInfo?.adresa || ""),
    },
  })

  const handleDownloadDeviz = async () => {
    try {
      setDownloading(true)
      const freshWork = await getLucrareById(lucrareId, { serverOnly: true })
      if (!freshWork) throw new Error("Tichetul nu mai este disponibil.")
      const latestVersion = versions[versions.length - 1]
      const clientSnapshot = freshWork.devizClientSnapshot || latestVersion?.clientSnapshot ||
        (latestVersion ? null : await loadDocumentClientSnapshot(freshWork))
      const documentWork = withDocumentClientSnapshot(freshWork, clientSnapshot)
      const shown = versionOnScreen("deviz", freshWork, savedVersion?.savedAt, needsSave)
      const input = buildPdfInput(documentWork, products, shown.number)
      if (!products.length) {
        const legacyUrl = String(freshWork.devizDocument?.url || "").trim()
        if (!legacyUrl) throw new Error("Adăugați cel puțin un produs în deviz.")
        const response = await fetch(`/api/download?lucrareId=${encodeURIComponent(lucrareId)}&type=deviz&url=${encodeURIComponent(legacyUrl)}`)
        if (!response.ok) throw new Error("Nu s-a putut descărca devizul.")
        triggerBlobDownload(await response.blob(), devizPdfFileName(input))
      } else {
        triggerBlobDownload(await generateDevizPdf(input), devizPdfFileName(input, shown.saved ? "" : "previzualizare"))
      }
    } catch (error) {
      toast({ title: "Eroare descărcare", description: error instanceof Error ? error.message : "Nu s-a putut genera PDF-ul.", variant: "destructive" })
    } finally {
      setDownloading(false)
    }
  }

  const handleDownloadVersion = async (index: number) => {
    const version = versions[index]
    try {
      setDownloadingVersionIndex(index)
      const freshWork = await getLucrareById(lucrareId, { serverOnly: true })
      if (!freshWork) throw new Error("Tichetul nu mai este disponibil.")
      const input = {
        ...buildPdfInput(withDocumentClientSnapshot(freshWork, version.clientSnapshot), version.products, index + 1),
        adjustmentPercent: inferOfferVersionAdjustmentPercent(version),
        preparedAt: formatPreparedDate(version.savedAt),
      }
      triggerBlobDownload(await generateDevizPdf(input), devizPdfFileName(input))
      toast({ title: "Deviz descărcat", description: `Versiunea ${index + 1} a fost descărcată în format PDF.` })
    } catch (error) {
      toast({ title: "Eroare descărcare", description: error instanceof Error ? error.message : "Nu s-a putut genera PDF-ul versiunii.", variant: "destructive" })
    } finally {
      setDownloadingVersionIndex(null)
    }
  }

  const handleSendDeviz = async () => {
    try {
      setSaving(true)

      const latestVersion = versions.length > 0 ? versions[versions.length - 1] : null
      if (!latestVersion) {
        throw new Error("Salvați întâi o versiune de deviz.")
      }

      const { freshWork, freshClient, recipient } = await loadWorkDocumentRecipient(lucrareId)
      setCurrentWork(freshWork)
      setClientData(freshClient)

      const clientSnapshot = latestVersion.clientSnapshot || null
      const documentWork = withDocumentClientSnapshot(freshWork, clientSnapshot)
      const versionNumber = savedVersionNumber("deviz", freshWork, latestVersion.savedAt)
      const input = buildPdfInput(documentWork, latestVersion.products, versionNumber)
      const blob = await generateDevizPdf(input)
      const fileName = devizPdfFileName(input)
      const attachmentBase64 = await blobToBase64(blob)
      const sentAtIso = new Date().toISOString()
      const number = ticketNumber(freshWork)
      const subject = number ? `Deviz pentru tichetul ${number}` : "Deviz pentru tichet"
      const html = `
        <div style="font-family:Arial,sans-serif;line-height:1.6;color:#0b1220">
          <h2 style="margin:0 0 12px;color:#0f56b3">${subject}</h2>
          <p style="margin:8px 0 12px;color:#0b1220">Atașat găsiți devizul aferent tichetului, cu pozițiile introduse manual.</p>
          <p style="margin:8px 0;color:#0b1220"><strong>Total fără TVA:</strong> ${latestVersion.total.toFixed(2)} lei</p>
          <p style="margin:8px 0;color:#64748b">Locație: ${documentWork.locatie || "-"}</p>
          <div style="margin-top:14px;font-size:11px;color:#6b7280">Acesta este un mesaj automat emis de FOM by NRG.</div>
        </div>
      `

      const mailResponse = await fetch("/api/users/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: [recipient],
          subject,
          html,
          attachments: [
            {
              filename: fileName,
              content: attachmentBase64,
              encoding: "base64",
              contentType: "application/pdf",
              lucrareId,
            },
          ],
          type: "DEVIZ",
          versionSavedAt: latestVersion.savedAt,
        }),
      })

      if (!mailResponse.ok) {
        const errorPayload = await mailResponse.json().catch(() => ({}))
        setLastEmailDebug({ status: "error", recipient, apiError: errorPayload })
        throw new Error(errorPayload?.error || errorPayload?.message || `Cerere invalidă (${mailResponse.status})`)
      }

      const mailJson = await mailResponse.json().catch(() => ({}))
      setLastEmailDebug({ status: "success", recipient, api: mailJson })

      await updateLucrare(lucrareId, {
        devizClientSnapshot: clientSnapshot,
        devizProducts: latestVersion.products,
        devizTotal: latestVersion.total,
        devizVAT: Number(vatPercent) || 0,
        devizAdjustmentPercent: Number(adjustmentPercent) || 0,
        devizPreparedBy: userData?.displayName || userData?.email || "—",
        devizPreparedAt: new Date(),
        devizSendCount: Number((freshWork as any)?.devizSendCount || 0) + 1,
        devizConditions: [] as any,
        devizDocument: {
          fileName,
          uploadedAt: sentAtIso,
          uploadedBy: userData?.displayName || userData?.email || "—",
          numarDeviz: commercialNumber("deviz", number, versionNumber),
          dataDeviz: sentAtIso.slice(0, 10),
        },
      } as any)

      void addUserLogEntry({
        utilizator: userData?.displayName || userData?.email || "Utilizator",
        utilizatorId: userData?.uid || "system",
        actiune: "Trimitere deviz",
        detalii: `Tichet: ${number || lucrareId}; Către: ${recipient}; Versiune: ${String(latestVersion.savedAt)}`,
        tip: "Informație",
        categorie: "Email",
      })

      toast({ title: "Deviz trimis", description: `S-a trimis devizul la: ${recipient}` })
    } catch (error) {
      console.error("Eroare la trimiterea devizului:", error)
      const message = error instanceof Error ? error.message : "Nu s-a putut trimite devizul."
      toast({ title: "Eroare trimitere", description: message, variant: "destructive" })
    } finally {
      sent.reload()
      setSaving(false)
    }
  }

  const busy = saving || downloading || downloadingVersionIndex !== null
  // Until the ticket is read, nothing can be typed over it.
  const unread = loading || !draft.ready
  const locked = !isPickedUp || unread || busy

  return (
    <DocumentEditorWindow
      kind="deviz"
      open={open}
      onClose={() => {
        setLastEmailDebug(null)
        onOpenChange(false)
      }}
      onDiscard={draft.unsaved ? draft.discard : undefined}
      busy={busy}
      pickup={!currentWork ? undefined : isPickedUp ? "done" : "required"}
      note={isPickedUp ? undefined : "Editorul este disponibil după preluarea tichetului de către dispecer."}
      needsSave={needsSave}
      save={{ label: saving ? "Se salvează..." : "Salvează", onClick: handleSave, disabled: unread || !products.length || !isPickedUp }}
      download={{
        label: downloading ? "Se generează..." : "Descarcă PDF",
        onClick: handleDownloadDeviz,
        disabled: unread || (!products.length && !currentWork?.devizDocument?.url),
      }}
      send={{ onClick: handleSendDeviz, disabled: unread || !savedVersion || needsSave || !isPickedUp }}
      sent={sent}
      history={{ versions, downloadingIndex: downloadingVersionIndex, onDownload: handleDownloadVersion, onRestore: handleRestore }}
    >
      <ProductTableForm products={products} onProductsChange={(rows) => draft.edit({ products: rows })} disabled={locked} allowDecimalQuantity />

      {autoDevizBreakdown && (
        <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {autoDevizBreakdown.totalMinutes > 0 ? (
            <>
              Manopera a fost calculata automat din durata interventiei: {autoDevizBreakdown.totalMinutes} min total,{" "}
              {Math.max(Number(devizIncludedMinutesSetting) || 30, 0)} min incluse in linia standard,{" "}
              {autoDevizBreakdown.extraMinutes} min suplimentare facturate pentru{" "}
              {autoDevizBreakdown.techCount} {autoDevizBreakdown.techCount === 1 ? "tehnician" : "tehnicieni"}.
              Rezultatul este {autoDevizBreakdown.billableHours.toFixed(2)} ore facturabile pe linia
              &nbsp;<span className="font-medium">Manopera service</span>.
            </>
          ) : (
            <>
              Liniile standard au fost generate automat. Nu s-a putut determina o durata valida a interventiei,
              asa ca linia <span className="font-medium">Manopera service</span> a fost initializata cu valoare 0.
            </>
          )}
        </div>
      )}

      <DocumentTotals
        vatPercent={vatPercent}
        discountInput={adjustmentInput}
        onDiscountChange={(value) => draft.edit({ adjustmentInput: value })}
        onDiscountBlur={() => draft.edit({ adjustmentInput: String(adjustmentPercent) })}
        disabled={locked}
        subtotal={total}
      />
      <DocumentRecipient
        kind="deviz"
        loading={loading}
        email={suggestedRecipient}
        locationLabel={presetLocationLabel}
        work={currentWork}
        sent={lastEmailDebug}
      />
    </DocumentEditorWindow>
  )
}
