"use client"

import { EmailAttachmentsField } from "@/components/offer/email-attachments-field"
import { validateOfferEmailSize, type OfferEmailAttachment } from "@/lib/offer/email-attachments"
import { workArrayUnion as arrayUnion } from "@/lib/installations/management-client"
import { useEffect, useMemo, useState } from "react"
import { ProductTableForm, type ProductItem } from "@/components/product-table-form"
import { updateLucrare, getLucrareById, getClientById, addUserLogEntry } from "@/lib/firebase/firestore"
import { useAuth } from "@/contexts/AuthContext"
import { toast } from "@/hooks/use-toast"
// Recipient selection temporarily disabled; show read-only info instead
import { useTargetList, useTargetValue } from "@/hooks/use-settings"
import {
  blobToBase64,
  buildPricingConditions,
  discountPercent,
  editorProducts,
  resolveLocationForWork,
  resolveRecipientEmailForLocation,
  sameContent,
  triggerBlobDownload,
} from "@/lib/work-documents/shared"
import { buildOfferPdfInput, buildOfferVersionPdfInput } from "@/lib/work-documents/offer-pdf-input"
import { savedVersionNumber, ticketNumber, versionOnScreen } from "@/lib/work-documents/document-number"
import { loadWorkDocumentRecipient } from "@/lib/work-documents/recipient"
import { buildOfferEmailContent, offerConditionsHtml } from "@/lib/work-documents/offer-email-content"
import { validateTicketOfferForSend } from "@/lib/work-documents/ticket-offer-validation"
import { readOfferTerms } from "@/lib/crm/offer-conditions"
import { loadDocumentClientSnapshot } from "@/lib/work-documents/load-document-client"
import type { DocumentClientSnapshot } from "@/lib/work-documents/document-client-snapshot"
import { DEFAULT_OFFER_VAT_PERCENT, getDefaultOfferVatPercent } from "@/lib/settings/offer-vat"
import { DocumentEditorWindow, DocumentRecipient, DocumentTotals } from "./document-editor-window"
import { useDocumentDraft } from "./use-document-draft"
import { useDocumentSends } from "./document-sends"

interface OfferEditorDialogProps {
  lucrareId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  initialProducts?: ProductItem[]
  // Optional location label from the parent page
  presetLocationLabel?: string
}

type OfferVersion = {
  emailAttachments?: OfferEmailAttachment[]
  clientSnapshot?: DocumentClientSnapshot
  savedAt: string
  savedBy?: string
  total: number
  products: ProductItem[]
  vatPercent?: number
  adjustmentPercent?: number
  adjustmentInput?: string
  conditions?: string[]
}

/** What can be changed in the offer. */
interface OfferContent {
  products: ProductItem[]
  termsPayment: string
  termsDelivery: string
  termsInstallation: string
  termsAdditional: string
  adjustmentInput: string
  emailAttachments: OfferEmailAttachment[]
}

/** The terms are read back without the spaces typed around them. */
const sameTerms = (a: unknown, b: unknown) => sameContent(readOfferTerms(a), readOfferTerms(b))

export function OfferEditorDialog({ lucrareId, open, onOpenChange, initialProducts = [], presetLocationLabel }: OfferEditorDialogProps) {
  const { userData } = useAuth()
  const canPrepareBeforePickup = userData?.role === "admin" || userData?.role === "dispecer"
  const draft = useDocumentDraft<OfferContent>("offer", lucrareId, {
    products: initialProducts,
    termsPayment: "",
    termsDelivery: "",
    termsInstallation: "",
    termsAdditional: "",
    adjustmentInput: "",
    emailAttachments: [],
  })
  const { products, termsPayment, termsDelivery, termsInstallation, termsAdditional, adjustmentInput, emailAttachments } = draft.content
  const conditions = buildPricingConditions(termsPayment, termsDelivery, termsInstallation, termsAdditional)
  const adjustmentPercent = discountPercent(adjustmentInput)
  const [attachmentsBusy, setAttachmentsBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [versions, setVersions] = useState<OfferVersion[]>([])
  const [loading, setLoading] = useState(true)
  // After the ticket: an e-mail is shown at one of its versions.
  const sent = useDocumentSends("offer", lucrareId, open && !loading)
  const [vatPercent, setVatPercent] = useState<number>(DEFAULT_OFFER_VAT_PERCENT)
  const [isPickedUp, setIsPickedUp] = useState<boolean>(true)
  const [statusOferta, setStatusOferta] = useState<string | undefined>(undefined)
  const [editingNewVersion, setEditingNewVersion] = useState(false)
  const [canSendOffer, setCanSendOffer] = useState(false)
  const [previewingPdf, setPreviewingPdf] = useState(false)
  const [downloadingVersionIndex, setDownloadingVersionIndex] = useState<number | null>(null)
  const [currentWork, setCurrentWork] = useState<any>(null)
  const [clientData, setClientData] = useState<any>(null)
  const [acceptedSavedAt, setAcceptedSavedAt] = useState<string | null>(null)
  const [rejectedSavedAt, setRejectedSavedAt] = useState<string | null>(null)
  const [rejectionReason, setRejectionReason] = useState<string | null>(null)
  // last send diagnostics (for screenshots / support)
  const [lastEmailDebug, setLastEmailDebug] = useState<any>(null)
  const { value: offerValidityDays } = useTargetValue<number>("offer.validityDays")
  const { items: paymentTermOptions } = useTargetList("offer.paymentTermsOptions")
  const { items: deliveryTermOptions } = useTargetList("offer.deliveryTermsOptions")
  const { items: installationTermOptions } = useTargetList("offer.installationTermsOptions")

  // Debug flag (client-side): set `localStorage.fom_debug_offer_email = "1"` then retry sending
  const isOfferEmailDebugEnabled = () => {
    try {
      if (typeof window === "undefined") return false
      return localStorage.getItem("fom_debug_offer_email") === "1"
    } catch {
      return false
    }
  }
  const dbg = (...args: any[]) => {
    try {
      if (!isOfferEmailDebugEnabled()) return
      // prefix ușor de filtrat în consola browserului
      console.log("[OfferEmailDebug]", ...args)
    } catch {}
  }

  // Read at each opening: the page behind does not know what was saved here since it was loaded.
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
      const savedVersions: OfferVersion[] = (current?.offerVersions || [])
        .map((version: OfferVersion) => ({ ...version, products: editorProducts(version.products) }))
      const last = savedVersions[savedVersions.length - 1]
      const terms = readOfferTerms(current?.conditiiOferta)
      const found = draft.read({
        products: editorProducts(current?.products),
        termsPayment: terms.payment,
        termsDelivery: terms.delivery,
        termsInstallation: terms.installation,
        termsAdditional: terms.additional,
        adjustmentInput: typeof last?.adjustmentInput === "string" ? last.adjustmentInput : String(Number(current?.offerAdjustmentPercent) || 0),
        emailAttachments: current?.emailAttachments || last?.emailAttachments || [],
      }, savedVersions.length)
      setVersions(savedVersions)
      setIsPickedUp(Boolean(current?.preluatDispecer))
      setStatusOferta(current?.statusOferta)
      // What was typed over a sent offer belongs to its new version.
      setEditingNewVersion(found && current?.statusOferta === "OFERTAT")
      setCurrentWork(current)
      setVatPercent(vat)

      try {
        const resp = current?.offerResponse
        const acceptedSnapshotAt = current?.acceptedOfferSnapshot?.savedAt || null
        const versionAt = current?.offerActionVersionSavedAt || null
        if (resp?.status === 'accept') {
          setAcceptedSavedAt(acceptedSnapshotAt ? String(acceptedSnapshotAt) : (versionAt ? String(versionAt) : null))
          setRejectedSavedAt(null)
          setRejectionReason(null)
        } else if (resp?.status === 'reject') {
          setAcceptedSavedAt(null)
          const rejAt = versionAt || current?.offerActionSnapshot?.savedAt || null
          setRejectedSavedAt(rejAt ? String(rejAt) : null)
          setRejectionReason(resp?.reason ? String(resp.reason) : null)
        } else {
          setAcceptedSavedAt(acceptedSnapshotAt ? String(acceptedSnapshotAt) : null)
          setRejectedSavedAt(null)
          setRejectionReason(null)
        }
      } catch {}

      // Backward-compatible: unele lucrări au doar clientInfo.id, altele au clientId.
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

  // no manual recipient selection; display-only suggestion handled via suggestedRecipient

  // read-only suggested recipient
  const suggestedRecipient = useMemo(() => {
    try {
      return resolveRecipientEmailForLocation(clientData, currentWork)
    } catch {
      return null
    }
  }, [clientData, currentWork])

  const total = useMemo(() => products.reduce((s, p) => s + (p.total || 0), 0), [products])

  // A saved version is needed before sending; one that is being prepared does not count yet.
  useEffect(() => {
    if (open) setCanSendOffer(versions.length > 0 && !editingNewVersion)
  }, [open, versions.length, editingNewVersion])

  const handleSave = async () => {
    if (attachmentsBusy || saving) return
    try {
      setSaving(true)
      const last = versions[versions.length - 1]
      const versionTotal = total * (1 - adjustmentPercent / 100)
      const changed = hasUnsavedOfferChanges || (last?.total ?? 0) !== versionTotal
        || last?.vatPercent !== vatPercent || last?.adjustmentPercent !== adjustmentPercent
        || (last?.adjustmentInput !== undefined && last.adjustmentInput !== adjustmentInput)
      if (!changed && !editingNewVersion && !draft.unsaved) {
        // Nu activăm trimiterea fără o salvare explicită a modificărilor
        setCanSendOffer((versions?.length || 0) > 0 && !editingNewVersion)
        toast({ title: "Oferta este deja salvată", description: "Nu există modificări de salvat." })
        return
      }
      // Keep the commercial settings with each new version so its PDF remains reproducible.
      const current = await getLucrareById(lucrareId, { serverOnly: true })
      if (!current) throw new Error("Tichetul nu mai este disponibil.")
      const clientSnapshot = await loadDocumentClientSnapshot(current)
      // Firestore cannot store undefined; omitted numeric inputs stay missing in drafts.
      const savedProducts = products.map(product => Object.fromEntries(
        Object.entries(product).filter(([, value]) => value !== undefined),
      )) as ProductItem[]
      const version: OfferVersion = {
        emailAttachments,
        clientSnapshot,
        savedAt: new Date().toISOString(),
        savedBy: userData?.displayName || userData?.email || "Unknown",
        total: versionTotal,
        products: savedProducts,
        vatPercent: Number(vatPercent) || 0,
        adjustmentPercent,
        adjustmentInput,
        conditions,
      }
      const existing = (current as any)?.offerVersions || []
      const newVersions = [...existing, version]
      await updateLucrare(lucrareId, {
        products: savedProducts,
        emailAttachments,
        // Save discounted total as the effective offer total
        offerTotal: versionTotal,
        offerVAT: Number(vatPercent) || 0,
        offerAdjustmentPercent: adjustmentPercent,
        offerVersions: arrayUnion(version) as any,
        conditiiOferta: conditions as any,
      } as any)
      draft.store({ ...draft.content, products: savedProducts }, newVersions.length)
      setVersions(newVersions)
      setEditingNewVersion(false)
      // allow sending after a new version is created și păstrăm dialogul deschis
      setCanSendOffer(true)
      toast({ title: "Ofertă salvată", description: "Versiunea curentă a fost salvată." })
      void fetch(`/api/lucrari/${encodeURIComponent(lucrareId)}/offer-prepared`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          snapshot: version,
          savedAt: version.savedAt,
          savedBy: version.savedBy,
          total: version.total,
        }),
      }).catch(() => {})
    } catch (error) {
      toast({ title: "Eroare salvare ofertă", description: error instanceof Error ? error.message : "Nu s-a putut salva oferta.", variant: "destructive" })
    } finally {
      setSaving(false)
    }
  }

  const handleRestore = async (index: number) => {
    try {
      setSaving(true)
      const v = versions[index]
      const restored = { products: v.products, emailAttachments: v.emailAttachments || [] }
      // Restaurăm produsele și totalul fără a crea o versiune nouă în istoric
      await updateLucrare(lucrareId, { ...restored, offerTotal: v.total } as any)
      draft.store(restored)
      // Istoricul rămâne neschimbat (nu adăugăm o versiune nouă)
    } finally {
      setSaving(false)
    }
  }

  const canEditOffer = (isPickedUp || canPrepareBeforePickup) && statusOferta !== "OFERTAT"
  // Until the ticket is read, nothing can be typed over it.
  const unread = loading || !draft.ready
  const locked = unread || saving || (!canEditOffer && !editingNewVersion)
  const sendFieldErrors = validateTicketOfferForSend({
    products, conditions,
    vat: vatPercent, adjustmentPercent: adjustmentInput,
  })
  const hasSendErrors = Object.keys(sendFieldErrors).length > 0
  const savedOffer = versions[versions.length - 1]
  const hasUnsavedOfferChanges = !sameContent(emailAttachments, savedOffer?.emailAttachments || []) || !!savedOffer && (
    !sameContent(products, savedOffer.products)
    || !sameTerms(conditions, savedOffer.conditions || currentWork?.conditiiOferta)
    || vatPercent !== (savedOffer.vatPercent ?? vatPercent)
    || Number(adjustmentInput.replace(',', '.')) !== (savedOffer.adjustmentPercent ?? currentWork?.offerAdjustmentPercent ?? 0)
  )
  const needsSave = hasUnsavedOfferChanges || draft.unsaved
  const canPreviewOfferPdf =
    (isPickedUp || canPrepareBeforePickup) && (statusOferta !== "OFERTAT" || editingNewVersion) && products.length > 0
  const startNewVersion = () => {
    if (savedOffer?.products?.length) draft.edit({ products: savedOffer.products })
    setEditingNewVersion(true)
    setCanSendOffer(false)
  }

  // Giving up the changes to a sent offer also gives up its new version.
  const discardChanges = () => {
    draft.discard()
    setEditingNewVersion(false)
  }

  const handleDownloadOfferPreview = async () => {
    if (!products.length) {
      toast({
        title: "Previzualizare indisponibilă",
        description: "Adăugați cel puțin un produs în ofertă.",
        variant: "destructive",
      })
      return
    }

    try {
      setPreviewingPdf(true)
      const freshWork = await getLucrareById(lucrareId, { serverOnly: true })
      if (!freshWork) throw new Error("Nu s-au putut încărca datele tichetului.")

      const savedVersion = !editingNewVersion ? versions[versions.length - 1] : undefined
      const clientSnapshot = savedVersion ? savedVersion.clientSnapshot : await loadDocumentClientSnapshot(freshWork)
      const { generateOfferPdf, offerPdfFileName } = await import("@/lib/utils/offer-pdf")
      const shown = versionOnScreen("offer", freshWork, savedOffer?.savedAt, needsSave || editingNewVersion)
      const input = buildOfferPdfInput({
        lucrareId,
        offerNumber: shown.number,
        work: freshWork,
        clientSnapshot,
        fallbackWork: currentWork,
        products,
        // As on the screen: the ticket has only the terms of the last saved version.
        conditions,
        vatPercent,
        adjustmentPercent,
        preparedByFallback: userData?.displayName || userData?.email || undefined,
      })
      const blob = await generateOfferPdf(input)
      triggerBlobDownload(blob, offerPdfFileName(input, shown.saved ? "" : "previzualizare"))
      toast({
        title: "Previzualizare descărcată",
        description: "Același PDF ca atașamentul din email la trimitere.",
      })
    } catch (e) {
      console.warn("Previzualizare PDF ofertă eșuată", e)
      const msg = e instanceof Error ? e.message : "Nu s-a putut genera PDF-ul."
      toast({ title: "Eroare previzualizare", description: msg, variant: "destructive" })
    } finally {
      setPreviewingPdf(false)
    }
  }

  const handleDownloadOfferVersion = async (index: number) => {
    const version = versions[index]
    if (!version?.products?.length) {
      toast({
        title: "Descărcare indisponibilă",
        description: "Versiunea selectată nu conține produse.",
        variant: "destructive",
      })
      return
    }

    try {
      setDownloadingVersionIndex(index)
      const freshWork = await getLucrareById(lucrareId)
      if (!freshWork) throw new Error("Nu s-au putut încărca datele tichetului.")

      const { generateOfferPdf, offerPdfFileName } = await import("@/lib/utils/offer-pdf")
      const versionNumber = index + 1
      const input = buildOfferVersionPdfInput({
        lucrareId,
        work: freshWork,
        fallbackWork: currentWork,
        version,
        versionNumber,
        fallbackVatPercent: vatPercent,
      })
      const blob = await generateOfferPdf(input)
      triggerBlobDownload(blob, offerPdfFileName(input))
      toast({
        title: "Ofertă descărcată",
        description: `Versiunea ${versionNumber} a fost descărcată în format PDF.`,
      })
    } catch (error) {
      console.warn("Descărcare versiune ofertă eșuată", error)
      const message = error instanceof Error ? error.message : "Nu s-a putut genera PDF-ul versiunii."
      toast({ title: "Eroare descărcare", description: message, variant: "destructive" })
    } finally {
      setDownloadingVersionIndex(null)
    }
  }

  const handleSendOffer = async () => {
    if (attachmentsBusy || saving) return
    if (hasSendErrors) {
      toast({ title: "Oferta este incompletă", description: Object.values(sendFieldErrors).join(" "), variant: "destructive" })
      return
    }
    if (needsSave) {
      toast({ title: "Salvați oferta", description: "Salvați modificările înainte de trimitere.", variant: "destructive" })
      return
    }
    try {
      setSaving(true)
      // generează token și link-uri
      // Folosim savedAt-ul ultimei versiuni salvate, pentru a putea marca corect versiunea ACCEPTATĂ în istoric
      const lastVersion = versions && versions.length ? versions[versions.length - 1] : undefined
      const computedSubtotal = (products || []).reduce((s: number, p: any) => s + (Number(p.total) || (Number(p.quantity)||0)*(Number(p.price)||0)), 0)
      const computedTotal = computedSubtotal * (1 - (Number(adjustmentPercent)||0)/100)
      const { freshWork, freshClient, recipient } = await loadWorkDocumentRecipient(lucrareId)
      const clientSnapshot = lastVersion?.clientSnapshot
      const currentSnapshot = {
        ...(clientSnapshot ? { clientSnapshot } : {}),
        products: (lastVersion?.products && Array.isArray(lastVersion.products)) ? lastVersion.products : products,
        total: typeof lastVersion?.total === 'number' ? lastVersion.total : computedTotal,
        vat: Number(vatPercent) || 0,
        adjustmentPercent: Number(adjustmentInput.replace(',', '.')),
        conditions,
        emailAttachments,
        savedAt: String(lastVersion?.savedAt || new Date().toISOString()),
      }
      setCurrentWork(freshWork)
      setClientData(freshClient)

      const tokenResp = await fetch('/api/offer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lucrareId, snapshot: currentSnapshot })
      })
      if (!tokenResp.ok) {
        const error = await tokenResp.json().catch(() => ({}))
        throw new Error(error.error || 'Nu s-a putut genera link-ul de ofertă')
      }
      const { acceptUrl, rejectUrl, reportUrl } = await tokenResp.json()

      setLastEmailDebug({
        at: new Date().toISOString(),
        status: "sending",
        suggestedRecipientAtUi: suggestedRecipient || null,
        candidateRaw: recipient,
        recipient,
      })

      // Lazy backfill (non-blocking): dacă putem deduce `clientId`/`locationId`, le salvăm pe lucrare
      // astfel încât pe viitor să nu mai depindem de nume (care se pot schimba).
      try {
        const patch: any = {}
        const cid = (freshWork as any)?.clientId || (freshWork as any)?.clientInfo?.id
        if (cid && !(freshWork as any)?.clientId) patch.clientId = String(cid)
        const loc = resolveLocationForWork(freshClient, freshWork)
        const locId = loc?.id
        if (locId && !(freshWork as any)?.locationId) patch.locationId = String(locId)
        if (!(freshWork as any)?.persoanaContactEmail) patch.persoanaContactEmail = recipient
        if (Object.keys(patch).length) {
          dbg("lazy backfill patch", patch)
          await updateLucrare(lucrareId, patch as any, undefined, undefined, true)
        }
      } catch (e) {
        dbg("lazy backfill failed (non-blocking)", e)
      }
  
      toast({ title: 'Se trimite ofertă', description: `Către: ${recipient}` })
  
      // construiește tabelul cu produse
      const { subject, headingHtml, introductionHtml } = buildOfferEmailContent(freshWork, reportUrl)
      const rows = (products || []).map((p: any) => `
        <tr>
          <td style="padding:6px;border:1px solid #e5e7eb">${p.name || ''}</td>
          <td style="padding:6px;border:1px solid #e5e7eb;text-align:center">${p.um || '-'}</td>
          <td style="padding:6px;border:1px solid #e5e7eb;text-align:right">${Number(p.quantity||0)}</td>
          <td style="padding:6px;border:1px solid #e5e7eb;text-align:right">${Number(p.price||0).toFixed(2)}</td>
          <td style="padding:6px;border:1px solid #e5e7eb;text-align:right">${((Number(p.quantity)||0)*(Number(p.price)||0)).toFixed(2)}</td>
        </tr>`).join('')
      const subtotalNoVat = (products || []).reduce((s: number, p: any) => s + (Number(p.quantity)||0)*(Number(p.price)||0), 0)
      const totalNoVat = subtotalNoVat * (1 - (Number(adjustmentPercent)||0)/100)
  
      // HTML email cu text introductiv, listă, tabel și butoane
      const bullets = (products || []).map((p: any) => `<li>${p?.name || ''}${p?.quantity ? ` — ${Number(p.quantity)} buc.` : ''}${p?.price ? ` @ ${Number(p.price).toFixed(2)} lei` : ''}</li>`).join('')
      const html = `
        <div style="font-family:Arial,sans-serif;line-height:1.6;color:#0b1220"> 
          <h2 style="margin:0 0 12px;color:#0f56b3">${headingHtml}</h2>

          <p style="margin:8px 0 6px;color:#0b1220">${introductionHtml}</p>
 

          <table style="border-collapse:collapse;width:100%;margin-top:8px;font-size:14px">
            <thead>
              <tr style="background:#f8fafc">
                <th style="padding:6px;border:1px solid #e5e7eb;text-align:left">Denumire</th>
                <th style="padding:6px;border:1px solid #e5e7eb;text-align:center">UM</th>
                <th style="padding:6px;border:1px solid #e5e7eb;text-align:right">Buc</th>
                <th style="padding:6px;border:1px solid #e5e7eb;text-align:right">PU (lei)</th>
                <th style="padding:6px;border:1px solid #e5e7eb;text-align:right">Total (lei)</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
            <tfoot>
              <tr>
                <td colspan="4" style="padding:8px;border:1px solid #e5e7eb;text-align:right;font-weight:600">Total fără TVA</td>
                <td style="padding:8px;border:1px solid #e5e7eb;text-align:right;font-weight:700">${totalNoVat.toFixed(2)}</td>
              </tr>
            </tfoot>
          </table>

          ${offerConditionsHtml(conditions)}

          <p style="margin:12px 0 6px;color:#0b1220">Vă rugăm să ne transmiteți poziția dvs. față de oferta de mai sus prin apăsarea butonului „acceptă/refuză”.</p>

          <p style="margin:10px 0 6px;color:#64748b">Link-ul este valabil ${String(offerValidityDays ?? 30)} de zile de la primirea emailului. După acceptare/refuzare, linkurile devin inactive.</p>
  
          <!-- Butoane -->
          <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-top:12px">
            <tr>
              <!-- Accept -->
              <td align="center" valign="middle" bgcolor="#16a34a" style="border-radius:6px;">
                <a href="${acceptUrl}" rel="noopener noreferrer"
                   style="display:inline-block;padding:12px 16px;font-weight:600;
                          font-family:Arial,sans-serif;font-size:14px;
                          color:#ffffff;text-decoration:none;border-radius:6px;">
                  Accept ofertă
                </a>
              </td>
              <td style="width:12px">&nbsp;</td>
              <!-- Refuz -->
              <td align="center" valign="middle" bgcolor="#dc2626" style="border-radius:6px;">
                <a href="${rejectUrl}" rel="noopener noreferrer"
                   style="display:inline-block;padding:12px 16px;font-weight:600;
                          font-family:Arial,sans-serif;font-size:14px;
                          color:#ffffff;text-decoration:none;border-radius:6px;">
                  Refuz ofertă
                </a>
              </td>
            </tr>
          </table>
  
          <div style="margin-top:10px;font-size:12px;color:#64748b"> 
            Dacă butoanele nu funcționează, folosiți direct link-urile: 
            <div style="margin-top:6px"> 
              Accept: <span style="word-break:break-all">
                <a href="${acceptUrl}" rel="noopener noreferrer" style="color:#0f56b3;text-decoration:underline">${acceptUrl}</a>
              </span> 
            </div> 
            <div> 
              Refuz: <span style="word-break:break-all">
                <a href="${rejectUrl}" rel="noopener noreferrer" style="color:#0f56b3;text-decoration:underline">${rejectUrl}</a>
              </span> 
            </div> 
          </div>

          <div style="margin-top:14px;font-size:11px;color:#6b7280">Acesta este un mesaj automat emis de FOM by NRG. Nu răspundeți la acest e-mail; această căsuță de e-mail nu este supravegheată de nicio persoană. Pentru neclarități sau alte detalii vă rugăm să contactați persoana atribuită contului dvs.</div>
        </div>`
  
      // atașament PDF ofertă pentru client
      let attachmentData: any[] | undefined = undefined
      {
        const currentProducts = products || []
        if (currentProducts.length) {
          const { generateOfferPdf, offerPdfFileName } = await import("@/lib/utils/offer-pdf")
          const input = buildOfferPdfInput({
            lucrareId,
            offerNumber: savedVersionNumber("offer", freshWork, lastVersion?.savedAt),
            work: freshWork,
            clientSnapshot,
            fallbackWork: currentWork,
            products: currentProducts,
            conditions,
            vatPercent,
            adjustmentPercent,
            preparedByFallback: userData?.displayName || userData?.email || undefined,
          })
          const blob = await generateOfferPdf(input)

          validateOfferEmailSize(emailAttachments, blob.size)
          const base64 = await blobToBase64(blob)
          attachmentData = [{ 
            filename: offerPdfFileName(input),
            content: base64, 
            encoding: 'base64', 
            contentType: 'application/pdf',
            lucrareId: lucrareId // pentru logging în emailEvents
          }]
        }
      }
      if (!attachmentData?.length) throw new Error("PDF-ul ofertei nu a putut fi generat.")

      // trimite email (cu atașament, dacă există)
      const resp = await fetch('/api/users/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: [recipient], subject, html, attachments: attachmentData, type: "OFFER", lucrareId })
      })
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}))
        const invalidList = Array.isArray(err?.invalidRecipients) && err.invalidRecipients.length
          ? ` | Destinatari invalizi: ${err.invalidRecipients.join(", ")}`
          : ""
        const apiMsg = err?.error || err?.message || `Cerere invalidă (${resp.status})`
        setLastEmailDebug((prev: any) => ({
          ...(prev || {}),
          status: "error",
          apiStatus: resp.status,
          apiError: err,
        }))
        throw new Error(`${apiMsg}${invalidList}${recipient ? ` | către: ${recipient}` : ""}`)
      }
      const okJson = await resp.json().catch(() => ({}))
      setLastEmailDebug((prev: any) => ({
        ...(prev || {}),
        status: "success",
        api: okJson,
      }))
  
      // marchează ca ofertat și salvează autorul/datele pregătirii ofertei
      await updateLucrare(lucrareId, {
        statusOferta: "OFERTAT",
        offerPreparedBy: userData?.displayName || userData?.email || "—",
        offerPreparedAt: new Date(),
      } as any)
      setStatusOferta("OFERTAT")
      setCanSendOffer(false)
      toast({ title: 'Ofertă trimisă', description: `S-a trimis oferta la: ${recipient}` })
      // log non‑blocking în colecția loguri
      void addUserLogEntry({
        utilizator: userData?.displayName || userData?.email || "Utilizator",
        utilizatorId: userData?.uid || "system",
        actiune: "Trimitere ofertă",
        detalii: `Tichet: ${ticketNumber(freshWork) || lucrareId}; Către: ${recipient}; Versiune: ${String(currentSnapshot.savedAt)}`,
        tip: "Informație",
        categorie: "Email",
      })
  
    } catch (e) {
      console.warn('Trimitere ofertă eșuată', e)
      const msg = e instanceof Error ? e.message : 'Nu s-a putut trimite emailul.'
      toast({ title: 'Eroare trimitere', description: msg, variant: 'destructive' })
      // log non‑blocking eroare trimitere
      void addUserLogEntry({
        utilizator: userData?.displayName || userData?.email || "Utilizator",
        utilizatorId: userData?.uid || "system",
        actiune: "Trimitere ofertă eșuată",
        detalii: `Tichet: ${ticketNumber(currentWork) || lucrareId}; Motiv: ${msg}`,
        tip: "Eroare",
        categorie: "Email",
      })
    } finally {
      sent.reload()
      setSaving(false)
    }
  }
  

  const busy = attachmentsBusy || saving || previewingPdf || downloadingVersionIndex !== null
  const waitsForPickup = !isPickedUp && !canPrepareBeforePickup
  const frozen = statusOferta === "OFERTAT" && !editingNewVersion
  const termFields = [
    { key: "payment", label: "Termen de plată", value: termsPayment, setValue: (value: string) => draft.edit({ termsPayment: value }), options: paymentTermOptions, placeholder: "ex: 100% în avans" },
    { key: "delivery", label: "Termen de livrare", value: termsDelivery, setValue: (value: string) => draft.edit({ termsDelivery: value }), options: deliveryTermOptions, placeholder: "ex: 30 zile lucrătoare de la plată" },
    { key: "installation", label: "Termen de instalare", value: termsInstallation, setValue: (value: string) => draft.edit({ termsInstallation: value }), options: installationTermOptions, placeholder: "ex: 1-2 zile lucrătoare de la livrare" },
  ]

  return (
    <DocumentEditorWindow
      kind="offer"
      open={open}
      onClose={() => {
        setLastEmailDebug(null)
        onOpenChange(false)
      }}
      onDiscard={draft.unsaved ? discardChanges : undefined}
      busy={busy}
      pickup={!currentWork ? undefined : isPickedUp ? "done" : waitsForPickup ? "required" : "waiting"}
      note={waitsForPickup
        ? "Editorul este disponibil după preluarea tichetului de către dispecer."
        : frozen ? "Oferta trimisă este înghețată. Creați o versiune nouă pentru modificări." : undefined}
      needsSave={needsSave}
      save={frozen
        ? { label: "Începe versiune nouă", onClick: startNewVersion, disabled: unread }
        : { label: saving ? "Se salvează..." : "Salvează", onClick: handleSave, disabled: locked || products.length === 0 }}
      // A sent offer can no longer change: its PDF is the one of the last saved version.
      download={{
        label: previewingPdf ? "Se generează..." : "Descarcă PDF",
        onClick: () => void (canPreviewOfferPdf ? handleDownloadOfferPreview() : handleDownloadOfferVersion(versions.length - 1)),
        disabled: unread || (!canPreviewOfferPdf && !savedOffer),
      }}
      send={{ onClick: handleSendOffer, disabled: unread || waitsForPickup || !canSendOffer || hasSendErrors || needsSave }}
      sent={sent}
      history={{
        versions,
        downloadingIndex: downloadingVersionIndex,
        onDownload: handleDownloadOfferVersion,
        onRestore: handleRestore,
        acceptedAt: acceptedSavedAt,
        rejectedAt: rejectedSavedAt,
        rejectionReason,
      }}
    >
      <ProductTableForm products={products} onProductsChange={(rows) => draft.edit({ products: rows })} disabled={locked} requireCompleteRows fieldErrors={sendFieldErrors} />
      {hasSendErrors && (
        <div role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <p className="font-medium">Completați toate câmpurile înainte de trimiterea ofertei:</p>
          <ul className="list-disc pl-5">{Object.entries(sendFieldErrors).map(([field, message]) => <li key={field}>{message}</li>)}</ul>
        </div>
      )}

      <div className="space-y-3">
        {termFields.map((term) => (
          <div key={term.key}>
            <label className="block text-xs text-muted-foreground mb-1">{term.label}</label>
            <input
              type="text"
              value={term.value}
              aria-label={term.label} aria-required="true" aria-invalid={!!sendFieldErrors[`conditions.${term.key}`]}
              onChange={(e) => term.setValue(e.target.value)}
              className="w-full border rounded px-2 py-1 text-sm"
              disabled={locked}
              placeholder={term.placeholder}
            />
            {!!term.options?.length && (
              <div className="mt-1 flex flex-wrap gap-1">
                {term.options.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className="text-[11px] px-2 py-0.5 rounded border hover:bg-muted"
                    onClick={() => term.setValue(option.name)}
                    disabled={locked}
                  >
                    {option.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        <div>
          <label htmlFor="offer-additional-info" className="block text-xs text-muted-foreground mb-1">Informații suplimentare (opțional)</label>
          <textarea
            id="offer-additional-info"
            rows={3}
            value={termsAdditional}
            onChange={(e) => draft.edit({ termsAdditional: e.target.value })}
            className="w-full border rounded px-2 py-1 text-sm"
            disabled={locked}
            placeholder="Apar în PDF și în email, la termeni și condiții"
          />
        </div>
      </div>

      <DocumentTotals
        vatPercent={vatPercent}
        discountInput={adjustmentInput}
        onDiscountChange={(value) => draft.edit({ adjustmentInput: value })}
        onDiscountBlur={() => {
          const n = Number(adjustmentInput.replace(',', '.'))
          if (adjustmentInput.trim() && Number.isFinite(n)) draft.edit({ adjustmentInput: String(n) })
        }}
        discountInvalid={!!sendFieldErrors.adjustmentPercent}
        disabled={locked}
        subtotal={total}
      />
      <DocumentRecipient
        kind="offer"
        loading={loading}
        email={suggestedRecipient}
        locationLabel={presetLocationLabel}
        work={currentWork}
        sent={lastEmailDebug}
      />
      <EmailAttachmentsField context={{ kind: "ticket", id: lucrareId }} value={emailAttachments} onChange={(files) => draft.edit({ emailAttachments: files })} onBusyChange={setAttachmentsBusy} disabled={locked || attachmentsBusy} />
    </DocumentEditorWindow>
  )
}
