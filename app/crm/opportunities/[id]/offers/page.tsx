"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { EmailAttachmentsField } from "@/components/offer/email-attachments-field"
import { validateOfferEmailSize, type OfferEmailAttachment } from "@/lib/offer/email-attachments"
import Link from "next/link"
import { useParams } from "next/navigation"
import { AlertCircle, Download, ExternalLink, FileCheck2, Mail, Save, Send, TableProperties } from "lucide-react"
import { useAuth } from "@/contexts/AuthContext"
import { Panel } from "@/components/crm"
import { OfferEvidencePanel } from "@/components/offer/offer-evidence-panel"
import { ProductTableForm, type ProductItem } from "@/components/product-table-form"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useFloatingDialog } from "@/components/ui/floating-dialog"
import { useUnsavedWindow } from "@/components/ui/unsaved-windows"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useToast } from "@/hooks/use-toast"
import { useTargetList } from "@/hooks/use-settings"
import { downloadTechnicianCrmFile } from "@/lib/crm/technician-client"
import { useCrmOpportunity } from "@/hooks/use-crm-opportunity"
import { resolveClientContactsForOpportunity } from "@/lib/crm/opportunity-contacts"
import { getCrmClientById, listCrmClientContacts } from "@/lib/crm/opportunities"
import { CrmOfferValidationError, deleteCrmOfferDraft, issueCrmOffer, listCrmOffers, saveCrmOfferDraft } from "@/lib/crm/offers"
import { isTerminalPipelineStageForOpportunityType } from "@/lib/crm/constants"
import { formatDateTime } from "@/lib/crm/presenters"
import { getDateValue } from "@/lib/crm/activity"
import { crmStorageProvider } from "@/lib/crm/storage/provider"
import { generateOfferPdf, offerPdfFileName, type OfferPdfInput } from "@/lib/utils/offer-pdf"
import { issuedOfferVersion } from "@/lib/work-documents/document-number"
import { cn } from "@/lib/utils"
import { blobToBase64, buildPricingConditions, isValidEmail, normalizeEmail } from "@/lib/work-documents/shared"
import { getCrmFileOpenUrl } from "@/lib/crm/file-preview"
import { DEFAULT_OFFER_VAT_PERCENT, getDefaultOfferVatPercent } from "@/lib/settings/offer-vat"
import { applyAdjustment, computeOfferSubtotal, parseAdjustmentPercent } from "@/lib/crm/offer-totals"
import { validateCrmOfferForIssue, type OfferFieldErrors } from "@/lib/crm/offer-validation"
import { readOfferTerms } from "@/lib/crm/offer-conditions"
import { ClientInfoText } from "@/components/offer/client-info-field"
import type { CrmClient, CrmClientContact, CrmOffer } from "@/lib/crm/types"

function createEmptyProduct(): ProductItem {
  return {
    id: `item_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: "",
    um: "buc",
    quantity: 1,
    price: 0,
    total: 0,
  }
}

function formatOfferStatus(offer: CrmOffer) {
  if (offer.status === "SENT" && !offer.actionUsedAt) {
    const expiresAt = getDateValue(offer.actionExpiresAt)
    if (expiresAt && Date.now() > expiresAt.getTime()) {
      return "EXPIRED"
    }
  }
  return offer.status
}

export default function OpportunityOffersPage() {
  const params = useParams()
  const { user, userData } = useAuth()
  const { toast } = useToast()
  const opportunityId = String(params?.id || "")
  const { opportunity, loading: opportunityLoading } = useCrmOpportunity(opportunityId, user?.uid)
  const isTechnician = userData?.role === "tehnician"

  const [loading, setLoading] = useState(true)
  const [offers, setOffers] = useState<CrmOffer[]>([])
  const [clientName, setClientName] = useState("")
  const [crmClient, setCrmClient] = useState<CrmClient | null>(null)
  const [contacts, setContacts] = useState<CrmClientContact[]>([])
  const [offerEditorOpen, setOfferEditorOpen] = useState(false)
  const floatingEditor = useFloatingDialog(offerEditorOpen)
  const [sourceOfferVersion, setSourceOfferVersion] = useState<number | null>(null)
  const loadedOfferVat = useRef(false)
  const [dossierOfferId, setDossierOfferId] = useState<string | null>(null)

  const [products, setProducts] = useState<ProductItem[]>([createEmptyProduct()])
  const [optionalProducts, setOptionalProducts] = useState<ProductItem[]>([])
  const [vatPercent, setVatPercent] = useState(String(DEFAULT_OFFER_VAT_PERCENT))
  const [adjustmentPercent, setAdjustmentPercent] = useState("0")
  const [commercialTerms, setCommercialTerms] = useState(() => readOfferTerms([]))
  const { items: paymentTermOptions } = useTargetList("offer.paymentTermsOptions")
  const { items: deliveryTermOptions } = useTargetList("offer.deliveryTermsOptions")
  const { items: installationTermOptions } = useTargetList("offer.installationTermsOptions")
  const [comments, setComments] = useState("")
  const [validityText, setValidityText] = useState("")
  const [fieldErrors, setFieldErrors] = useState<OfferFieldErrors>({})
  const [subject, setSubject] = useState("")
  const [emailAttachments, setEmailAttachments] = useState<OfferEmailAttachment[]>([])
  const [attachmentsBusy, setAttachmentsBusy] = useState(false)
  const [message, setMessage] = useState("")
  const [editingDraftOfferId, setEditingDraftOfferId] = useState<string | null>(null)
  const [savingDraft, setSavingDraft] = useState(false)
  const [issuingOffer, setIssuingOffer] = useState(false)
  const [deletingDraftOfferId, setDeletingDraftOfferId] = useState<string | null>(null)
  const [startingNewOffer, setStartingNewOffer] = useState(false)
  const [editorBaseline, setEditorBaseline] = useState<string | null>(null)
  const captureEditorBaseline = useRef(false)
  const editorFingerprint = JSON.stringify({ products, optionalProducts, vatPercent, adjustmentPercent, commercialTerms, comments, validityText, subject, message, emailAttachments })
  // Capture the applied form after all state setters commit, including identical snapshots.
  useEffect(() => {
    if (captureEditorBaseline.current) {
      setEditorBaseline(editorFingerprint)
      captureEditorBaseline.current = false
    }
  })
  const hasUnsavedOffer = editorBaseline !== null && editorBaseline !== editorFingerprint
  // Also while the editor is closed: what was typed stays on the page and is lost only by leaving it.
  useUnsavedWindow(hasUnsavedOffer, savingDraft || issuingOffer)

  const subtotal = useMemo(() => computeOfferSubtotal(products), [products])
  const adjustment = parseAdjustmentPercent(adjustmentPercent)
  const total = applyAdjustment(subtotal, adjustment)

  /** Same resolution as opportunity layout Context CRM rail (all client contacts + primary). */
  const primaryContact = useMemo(
    () => resolveClientContactsForOpportunity(contacts, opportunity ?? null).primary,
    [contacts, opportunity]
  )

  const primaryRecipientEmail = useMemo(() => {
    if (!primaryContact?.email) return ""
    return normalizeEmail(primaryContact.email)
  }, [primaryContact])

  const primaryRecipientName = primaryContact?.name?.trim() || ""

  const isTerminalStage = useMemo(
    () =>
      opportunity ? isTerminalPipelineStageForOpportunityType(opportunity.opportunityType, opportunity.pipelineStage) : false,
    [opportunity]
  )

  const editorUnavailable = isTechnician || isTerminalStage
  const editorBusy = attachmentsBusy || savingDraft || issuingOffer || Boolean(deletingDraftOfferId) || startingNewOffer
  const canOpenEditor = !editorUnavailable && !editorBusy && Boolean(primaryContact?.email && isValidEmail(primaryRecipientEmail))

  const load = async () => {
    if (!opportunity || !user?.uid) return
    const clientId = String(opportunity.clientId || "").trim()
    if (!clientId) {
      setOffers([])
      setContacts([])
      setClientName("")
      setCrmClient(null)
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      // Contacts + client must not be blocked if listCrmOffers (API) fails
      const [contactRows, clientRow] = await Promise.all([listCrmClientContacts(clientId), getCrmClientById(clientId)])
      setContacts(contactRows)
      setCrmClient(clientRow ?? null)
      setClientName(clientRow?.name || "")
    } catch (error) {
      console.error("[CRM Offers] Failed to load contacts", error)
      setCrmClient(null)
      setClientName("")
      toast({
        title: "Contacte indisponibile",
        description: error instanceof Error ? error.message : "Nu s-au putut încărca contactele clientului.",
        variant: "destructive",
      })
    }
    try {
      const offerRows = await listCrmOffers(opportunityId)
      setOffers(offerRows)
    } catch (error) {
      console.error("[CRM Offers] Failed to load offer list", error)
      setOffers([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opportunity?.id, opportunity?.clientId, user?.uid])

  useEffect(() => {
    let active = true
    void getDefaultOfferVatPercent().then((vat) => {
      if (active && !loadedOfferVat.current) setVatPercent(String(vat))
    })
    return () => { active = false }
  }, [])

  if (opportunityLoading) {
    return (
      <Panel title="Oferte" size="comfortable" className="[&>header]:hidden xl:[&>header]:block">
        <p className="text-sm text-neutral-500">Se încarcă oportunitatea…</p>
      </Panel>
    )
  }

  if (!opportunity) {
    return (
      <Panel title="Oferte" size="comfortable" className="[&>header]:hidden xl:[&>header]:block">
        <p className="text-sm text-neutral-500">Fără acces la oportunitate.</p>
      </Panel>
    )
  }

  const buildConditions = () => buildPricingConditions(
    commercialTerms.payment.trim(), commercialTerms.delivery.trim(), commercialTerms.installation.trim(), commercialTerms.additional,
  )

  const buildSnapshot = () => ({
    products: products.map((row) => ({
      id: row.id,
      name: String(row.name || ""),
      um: String(row.um || ""),
      quantity: row.quantity,
      price: row.price,
      total: Number(row.total || Number(row.quantity || 0) * Number(row.price || 0)),
    })),
    optionalProducts: optionalProducts,
    validityText: validityText.trim(),
    vatPercent: Number(vatPercent.replace(",", ".")) || 0,
    adjustmentPercent: adjustmentPercent.trim() ? Number(adjustmentPercent.replace(",", ".")) : Number.NaN,
    conditions: buildConditions(),
    comments: comments.trim(),
    subtotal,
    total,
  })

  const resetEditor = async () => {
    loadedOfferVat.current = true
    const vat = await getDefaultOfferVatPercent()
    const opportunityName = opportunity.displayTitle?.trim() || [opportunity.code, opportunity.title].filter((part) => part?.trim()).join(" - ")
    captureEditorBaseline.current = true
    setEditingDraftOfferId(null)
    setSourceOfferVersion(null)
    setEmailAttachments([])
    setProducts([createEmptyProduct()])
    setOptionalProducts([])
    setVatPercent(String(vat))
    setAdjustmentPercent("0")
    setCommercialTerms(readOfferTerms([]))
    setComments("")
    setValidityText("")
    setSubject(`Ofertă ${opportunityName}`)
    setMessage(`Bună ziua,\n\nVă transmitem oferta comercială pentru oportunitatea ${opportunityName}${clientName ? ` — ${clientName}` : ""}.\n\nPuteți accepta sau refuza oferta din acest email, folosind butoanele incluse în mesaj.\n\nCu stimă,`)
    setFieldErrors({})
  }

  const loadOfferInEditor = (offer: CrmOffer) => {
    if (!canOpenEditor || savingDraft || issuingOffer) return
    const snapshot = offer.snapshot
    if (!snapshot) return
    if (hasUnsavedOffer && !window.confirm(`Există modificări nesalvate. Renunți la ele și deschizi oferta V${offer.version}?`)) {
      setOfferEditorOpen(true)
      return
    }
    captureEditorBaseline.current = true
    loadedOfferVat.current = true
    setVatPercent(snapshot.vatPercent == null || !Number.isFinite(snapshot.vatPercent) ? "" : String(snapshot.vatPercent))
    setProducts(
      (snapshot.products || []).length
        ? snapshot.products.map((row) => ({ ...row })) as ProductItem[]
        : [createEmptyProduct()]
    )
    setOptionalProducts((snapshot.optionalProducts || []).map((row) => ({ ...row })) as ProductItem[])
    setAdjustmentPercent(snapshot.adjustmentPercent == null || !Number.isFinite(snapshot.adjustmentPercent) ? "" : String(snapshot.adjustmentPercent))
    setCommercialTerms(readOfferTerms(snapshot.conditions))
    setComments(snapshot.comments || "")
    setValidityText(snapshot.validityText || "")
    setFieldErrors({})
    setSubject(offer.subject || "")
    setMessage(offer.message || "")
    setEmailAttachments(offer.emailAttachments || [])
    setEditingDraftOfferId(offer.status === "DRAFT" ? offer.id : null)
    setSourceOfferVersion(offer.status === "DRAFT" ? null : offer.version)
    setOfferEditorOpen(true)
    window.scrollTo({ top: 0, behavior: "smooth" })
  }

  const openEditorClick = async () => {
    if (editorBusy) return
    if (editorUnavailable) {
      toast({
        title: "Editor indisponibil",
        description: isTechnician
          ? "Nu aveți drepturi de editare pentru oferte."
          : "Oportunitatea este în stadiu final; oferta nu mai poate fi editată aici.",
        variant: "destructive",
      })
      return
    }
    if (!primaryRecipientEmail || !isValidEmail(primaryRecipientEmail)) {
      toast({
        title: "Contact principal incomplet",
        description: "Contactul principal trebuie să aibă email setat. Îl puteți seta din antetul paginii oportunității.",
        variant: "destructive",
      })
      return
    }
    if (hasUnsavedOffer &&
      !window.confirm("Există modificări nesalvate. Renunți la ele și începi o ofertă nouă?")) {
      setOfferEditorOpen(true)
      return
    }
    setStartingNewOffer(true)
    try {
      await resetEditor()
      setOfferEditorOpen(true)
    } finally {
      setStartingNewOffer(false)
    }
  }

  const showFieldErrors = (errors: OfferFieldErrors) => {
    setFieldErrors(errors)
    const first = Object.keys(errors)[0]
    requestAnimationFrame(() => {
      const element = Array.from(document.querySelectorAll<HTMLElement>("[data-offer-field]")).find((node) => node.dataset.offerField === first)
      element?.focus()
      element?.scrollIntoView({ block: "center", behavior: "smooth" })
    })
  }

  const fieldProps = (key: string) => ({
    "data-offer-field": key,
    "aria-invalid": Boolean(fieldErrors[key]),
    "aria-describedby": fieldErrors[key] ? `offer-error-${key}` : undefined,
  })
  const fieldError = (key: string) => fieldErrors[key] ? (
    <p id={`offer-error-${key}`} className="text-sm text-red-600">{fieldErrors[key]}</p>
  ) : null

  const handleDeleteDraft = async (offer: CrmOffer) => {
    if (isTechnician || offer.status !== "DRAFT" || editorBusy) return
    if (!window.confirm(`Ștergi draftul V${offer.version}? Această acțiune nu poate fi anulată.`)) return
    setDeletingDraftOfferId(offer.id)
    try {
      await deleteCrmOfferDraft(opportunityId, offer.id)
      setOffers((rows) => rows.filter((row) => row.id !== offer.id))
      if (editingDraftOfferId === offer.id) {
        setOfferEditorOpen(false)
        await resetEditor()
      }
      toast({ title: "Draft șters", description: `Draftul V${offer.version} a fost șters.` })
      window.dispatchEvent(new CustomEvent("crm:activity-refresh", { detail: { opportunityId } }))
    } catch (error) {
      toast({ title: "Nu s-a putut șterge draftul", description: error instanceof Error ? error.message : "Eroare neașteptată.", variant: "destructive" })
    } finally {
      setDeletingDraftOfferId(null)
    }
  }

  const handleSaveDraft = async () => {
    if (!user?.uid || editorBusy) return
    if (!primaryRecipientEmail || !isValidEmail(primaryRecipientEmail)) {
      toast({
        title: "Nu se poate salva",
        description: "Contactul principal trebuie să aibă email valid în CRM.",
        variant: "destructive",
      })
      return
    }
    setSavingDraft(true)
    try {
      const offerId = await saveCrmOfferDraft({
        offerId: editingDraftOfferId || undefined,
        opportunityId,
        snapshot: buildSnapshot(),
        recipientEmail: primaryRecipientEmail,
        recipientName: primaryRecipientName,
        subject: subject.trim(),
        message: message.trim(),
        emailAttachments,
        actorId: user.uid,
      })
      setEditingDraftOfferId(offerId)
      setEditorBaseline(editorFingerprint)
      toast({ title: "Draft salvat", description: "Oferta a fost salvată ca draft." })
      await load()
    } catch (error) {
      toast({
        title: "Nu s-a putut salva draftul",
        description: error instanceof Error ? error.message : "Eroare neașteptată.",
        variant: "destructive",
      })
    } finally {
      setSavingDraft(false)
    }
  }

  const handleIssueOffer = async () => {
    if (!user?.uid || editorBusy) return
    const email = primaryRecipientEmail
    if (!isValidEmail(email)) {
      toast({
        title: "Email invalid",
        description: "Contactul principal trebuie să aibă email setat în CRM.",
        variant: "destructive",
      })
      return
    }

    const errors = validateCrmOfferForIssue({
      subject, message,
      snapshot: { products, optionalProducts, validityText, conditions: buildConditions(), comments, vatPercent, adjustmentPercent: adjustmentPercent.replace(",", ".") },
    })
    if (Object.keys(errors).length) {
      showFieldErrors(errors)
      toast({ title: "Oferta este incompletă", description: "Completați câmpurile evidențiate înainte de emitere.", variant: "destructive" })
      return
    }
    setFieldErrors({})
    setIssuingOffer(true)
    try {
      const snapshot = buildSnapshot()
      const input: OfferPdfInput = {
        id: opportunity.id,
        numarRaport: opportunity.code,
        // Read again: somebody else may have added an offer since the page was opened.
        offerNumber: issuedOfferVersion(await listCrmOffers(opportunityId), editingDraftOfferId),
        client: clientName || opportunity.title,
        attentionTo: primaryRecipientName,
        fromCompany: "NRG Access Systems SRL",
        products: snapshot.products.map((row) => ({
          name: row.name,
          quantity: row.quantity,
          price: row.price,
          um: row.um,
        })),
        optionalProducts: snapshot.optionalProducts.map((row) => ({
          name: row.name,
          quantity: row.quantity,
          price: row.price,
          um: row.um,
        })),
        offerVAT: snapshot.vatPercent,
        adjustmentPercent: snapshot.adjustmentPercent,
        conditions: snapshot.conditions,
        validityText: snapshot.validityText,
        locationName: opportunity.displayTitle || opportunity.title,
        preparedBy: userData?.displayName || userData?.email || user.uid,
        preparedAt: new Date().toISOString(),
        beneficiar: {
          name: (crmClient?.name || clientName || opportunity.title).trim() || opportunity.title,
          cui: crmClient?.cui,
          address: crmClient?.address || "",
        },
      }
      const blob = await generateOfferPdf(input)

      validateOfferEmailSize(emailAttachments, blob.size)
      const file = new File([blob], offerPdfFileName(input), { type: "application/pdf" })
      const uploaded = await crmStorageProvider.uploadOpportunityFile({
        opportunityId,
        file,
      })
      const attachmentBase64 = await blobToBase64(blob)

      await issueCrmOffer({
        opportunityId,
        draftOfferId: editingDraftOfferId || undefined,
        recipientEmail: email,
        recipientName: primaryRecipientName,
        subject: subject.trim(),
        message: message.trim(),
        emailAttachments,
        snapshot,
        pdfUrl: uploaded.url,
        pdfStoragePath: uploaded.path,
        pdfFilename: uploaded.filename,
        pdfMime: uploaded.mime,
        pdfSize: uploaded.size,
        attachmentBase64,
      })

      setOfferEditorOpen(false)
      await resetEditor()
      toast({
        title: "Ofertă emisă",
        description: "Oferta a fost trimisă pe email către contactul principal.",
      })
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("crm:activity-refresh", { detail: { opportunityId } }))
      }
      await load()
    } catch (error) {
      if (error instanceof CrmOfferValidationError) showFieldErrors(error.fieldErrors)
      toast({
        title: "Nu s-a putut emite oferta",
        description: error instanceof Error ? error.message : "Eroare neașteptată.",
        variant: "destructive",
      })
    } finally {
      setIssuingOffer(false)
    }
  }

  const offerEditorGrid = (
    <div className="grid min-h-0 min-w-0 grid-cols-1 gap-6 pb-1 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] lg:items-start">
        <Card className="border-neutral-200 shadow-sm">
          <CardHeader className="space-y-1 border-b border-neutral-100 bg-neutral-50/80 pb-4">
            <CardTitle className="flex items-center gap-2 text-base font-semibold text-neutral-900">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-100 text-blue-700">
                <TableProperties className="h-4 w-4" />
              </span>
              Poziții și costuri
            </CardTitle>
            <CardDescription>Completați denumirile pe mai multe rânduri dacă e nevoie; tabelul poate fi derulat orizontal pe ecrane înguste.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 pt-5">
            <div data-testid="offer-products-section">
              <ProductTableForm
                products={products}
                requireCompleteRows
                fieldPath="snapshot.products"
                fieldErrors={fieldErrors}
                focusField={Object.keys(fieldErrors)[0]}
                onProductsChange={setProducts}
                disabled={false}
                showTitle={false}
                tableScrollClassName="max-h-[min(52vh,440px)]"
              />
            </div>
            {fieldError("snapshot.products")}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-neutral-200 bg-neutral-50/90 px-3 py-2.5 text-sm text-neutral-700">
              <span>
                Total fără TVA:{" "}
                <strong data-testid="offer-subtotal" className="tabular-nums text-neutral-900">
                  {subtotal.toFixed(2)} lei
                </strong>
              </span>
              <span className="hidden sm:inline text-neutral-300">|</span>
              <span>
                Total ajustat:{" "}
                <strong data-testid="offer-total" className="tabular-nums text-neutral-900">
                  {total.toFixed(2)} lei
                </strong>
              </span>
              {editingDraftOfferId ? (
                <Badge variant="outline" className="ml-auto">
                  Draft: {editingDraftOfferId}
                </Badge>
              ) : null}
            </div>

            <div
              data-testid="offer-optionals-section"
              className="space-y-3 rounded-lg border border-dashed border-neutral-300 bg-white p-3"
            >
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold text-neutral-900">Accesorii opționale</h3>
                <p className="text-xs text-neutral-500">
                  Apar în PDF cu preț, dar nu se adaugă la totalul ofertei.
                </p>
              </div>
              <ProductTableForm
                products={optionalProducts}
                requireCompleteRows
                fieldPath="snapshot.optionalProducts"
                fieldErrors={fieldErrors}
                focusField={Object.keys(fieldErrors)[0]}
                onProductsChange={setOptionalProducts}
                disabled={false}
                showTitle={false}
                tableScrollClassName="max-h-[min(36vh,320px)]"
                footerTotalLabel="Total opționale (nu se adună la ofertă)"
              />
            </div>
          </CardContent>
        </Card>

        <Card className="border-neutral-200 shadow-sm">
          <CardHeader className="space-y-1 border-b border-neutral-100 bg-neutral-50/80 pb-4">
            <CardTitle className="flex items-center gap-2 text-base font-semibold text-neutral-900">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
                <Mail className="h-4 w-4" />
              </span>
              Email și condiții
            </CardTitle>
            <CardDescription>La emitere, completați câmpurile ofertei; comentariile interne sunt opționale. Drafturile pot fi salvate incomplete.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 pt-5">
            <div className="grid gap-2">
              <Label htmlFor="offer-email-subject" className="text-sm font-medium text-neutral-800">
                Subiect
              </Label>
              <Input
                {...fieldProps("subject")}
                id="offer-email-subject"
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                placeholder="Ex.: Ofertă OP.25"
                className="h-10"
              />
              {fieldError("subject")}
            </div>
            <div className="grid gap-2">
              <Label htmlFor="offer-email-body" className="text-sm font-medium text-neutral-800">
                Mesaj
              </Label>
              <Textarea
                {...fieldProps("message")}
                id="offer-email-body"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder="Textul din corpul emailului…"
                className="min-h-[140px] resize-y text-sm leading-relaxed"
              />
              {fieldError("message")}
            </div>
            <EmailAttachmentsField context={{ kind: "crm", id: opportunityId }} value={emailAttachments} onChange={setEmailAttachments} onBusyChange={setAttachmentsBusy} disabled={editorBusy || editorUnavailable} />
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="offer-vat" className="text-sm font-medium text-neutral-800">
                  TVA (%)
                </Label>
                <Input
                  {...fieldProps("snapshot.vatPercent")}
                  id="offer-vat"
                  value={vatPercent}
                  readOnly
                  title="Cota TVA se modifică în Setări → Sistem"
                  className="h-10 bg-muted text-muted-foreground cursor-not-allowed"
                />
                {fieldError("snapshot.vatPercent")}
              </div>
              <div className="grid gap-2">
                <Label htmlFor="offer-adjustment" className="text-sm font-medium text-neutral-800">
                  Discount / ajustare (%)
                </Label>
                <Input
                  {...fieldProps("snapshot.adjustmentPercent")}
                  id="offer-adjustment"
                  value={adjustmentPercent}
                  onChange={(event) => setAdjustmentPercent(event.target.value)}
                  placeholder="0"
                  className="h-10"
                />
                {fieldError("snapshot.adjustmentPercent")}
              </div>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="offer-validity">Valabilitatea ofertei</Label>
              <Textarea id="offer-validity" {...fieldProps("snapshot.validityText")} value={validityText} onChange={(event) => setValidityText(event.target.value)} placeholder="Ex.: 30 de zile de la emitere" className="min-h-[72px]" />
              {fieldError("snapshot.validityText")}
            </div>
            <div className="grid gap-3">
              <p className="text-sm font-medium text-neutral-800">Condiții comerciale</p>
              {([
                { key: "payment", label: "Termen de plată", placeholder: "ex: 100% în avans", options: paymentTermOptions },
                { key: "delivery", label: "Termen de livrare", placeholder: "ex: 30 zile lucrătoare de la plată", options: deliveryTermOptions },
                { key: "installation", label: "Termen de instalare", placeholder: "ex: 1-2 zile lucrătoare de la livrare", options: installationTermOptions },
              ] as const).map(({ key, label, placeholder, options }) => (
                <div key={key} className="grid gap-2">
                  <Label htmlFor={`offer-terms-${key}`}>{label}</Label>
                  <Input
                    id={`offer-terms-${key}`}
                    {...fieldProps(`snapshot.conditions.${key}`)}
                    value={commercialTerms[key]}
                    onChange={(event) => setCommercialTerms((terms) => ({ ...terms, [key]: event.target.value }))}
                    placeholder={placeholder}
                  />
                  {options.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {options.map((option) => (
                        <Button key={option.id} type="button" variant="outline" size="sm" className="h-auto px-2 py-0.5 text-xs" title="Inserează din Setări"
                          onClick={() => setCommercialTerms((terms) => ({ ...terms, [key]: option.name }))}>
                          {option.name}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                  {fieldError(`snapshot.conditions.${key}`)}
                </div>
              ))}
              <div className="grid gap-2">
                <Label htmlFor="offer-additional-conditions">Informații suplimentare (opțional)</Label>
                <Textarea id="offer-additional-conditions" value={commercialTerms.additional}
                  onChange={(event) => setCommercialTerms((terms) => ({ ...terms, additional: event.target.value }))}
                  placeholder="Apar în PDF și în email, la termeni și condiții" />
              </div>
              {fieldError("snapshot.conditions")}
            </div>
            <div className="grid gap-2">
              <Label htmlFor="offer-comments" className="text-sm font-medium text-neutral-800">
                Comentarii interne (opțional)
              </Label>
              <Textarea
                {...fieldProps("snapshot.comments")}
                id="offer-comments"
                value={comments}
                onChange={(event) => setComments(event.target.value)}
                placeholder="Comentarii interne opționale; nu apar în email sau PDF"
                className="min-h-[88px] resize-y text-sm leading-relaxed"
              />
              {fieldError("snapshot.comments")}
            </div>
          </CardContent>
        </Card>
    </div>
  )

  const offerEditorFooter = (
    <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end sm:gap-2">
      {!isTechnician && editingDraftOfferId && offers.some((offer) => offer.id === editingDraftOfferId && offer.status === "DRAFT") ? (
        <Button
          variant="outline"
          className="h-10 w-full text-red-700 hover:text-red-800 sm:mr-auto sm:w-auto"
          data-testid="offer-delete-current-draft"
          disabled={editorBusy}
          onClick={() => {
            const draft = offers.find((offer) => offer.id === editingDraftOfferId && offer.status === "DRAFT")
            if (draft) void handleDeleteDraft(draft)
          }}
        >
          {deletingDraftOfferId === editingDraftOfferId ? "Se șterge…" : "Șterge draft"}
        </Button>
      ) : null}
      <Button
        variant="outline"
        onClick={handleSaveDraft}
        disabled={editorBusy}
        className="h-10 w-full min-w-0 sm:w-auto"
      >
        <Save className="mr-1.5 h-4 w-4 shrink-0" />
        {savingDraft ? "Se salvează..." : "Salvează draft"}
      </Button>
      <Button onClick={handleIssueOffer} disabled={editorBusy} className="h-10 w-full min-w-0 sm:w-auto">
        <Send className="mr-1.5 h-4 w-4 shrink-0" />
        {issuingOffer ? "Se emite..." : "Emite ofertă"}
      </Button>
    </div>
  )

  return (
    <Panel
      title="Oferte"
      subtitle=""
      size="comfortable"
      className="flex min-h-0 flex-1 flex-col overflow-hidden [&>header]:hidden xl:[&>header]:block"
      contentClassName="flex min-h-0 flex-1 flex-col"
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="p-4 border rounded-md bg-blue-50 border-blue-200 mb-4">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <div className="h-6 w-6 rounded-full bg-blue-500 flex items-center justify-center shrink-0">
                <span className="text-white text-sm font-bold">O</span>
              </div>
              <h4 className="text-base font-semibold text-blue-900">Ofertare</h4>
            </div>
          </div>

          {editorUnavailable && (
            <div className="flex items-start gap-3 text-sm bg-gradient-to-r from-amber-50 to-orange-50 text-amber-800 border-l-4 border-amber-400 rounded-r-lg px-4 py-3 shadow-sm mb-4">
              <div className="flex-shrink-0">
                <AlertCircle className="h-4 w-4 text-amber-500" />
              </div>
              <div className="flex-1">
                <p className="font-medium text-amber-900">Editor indisponibil</p>
                <p className="text-amber-700 mt-1">
                  {isTechnician
                    ? "Nu aveți drepturi de editare pentru oferte."
                    : "Oportunitatea este în stadiu final; oferta nu mai poate fi editată aici."}
                </p>
              </div>
            </div>
          )}

          <div className="space-y-4">
            <div className="flex flex-wrap gap-8">
              <div className="space-y-2 min-w-[200px]">
                <Label className={`text-sm font-medium ${!primaryContact ? "text-gray-500" : "text-blue-800"}`}>Contact principal</Label>
                <div className="text-sm text-neutral-800 rounded-md border border-blue-200 bg-white/80 px-3 py-2">
                  {loading ? (
                    <p className="text-neutral-500">Se încarcă contactele…</p>
                  ) : primaryContact ? (
                    <>
                      <p className="font-medium">{primaryRecipientName || "—"}</p>
                      <p className="text-neutral-600">{primaryRecipientEmail || "Fără email"}</p>
                    </>
                  ) : (
                    <p className="text-neutral-500">Niciun contact asociat clientului.</p>
                  )}
                </div>
                {!loading && !primaryRecipientEmail && primaryContact && (
                  <p className="text-xs text-amber-800">Adăugați email la contact sau alegeți un alt contact principal din antetul oportunității.</p>
                )}
                {!loading && !primaryContact && (
                  <p className="text-xs text-neutral-600">
                    Asociați contacte clientului și setați contactul principal din{" "}
                    <Link href={`/crm/opportunities/${opportunityId}/timeline`} className="text-blue-700 underline underline-offset-2">
                      pagina oportunității
                    </Link>
                    .
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label className={`text-sm font-medium ${!canOpenEditor ? "text-gray-500" : "text-blue-800"}`}>Editor ofertă</Label>
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={openEditorClick}
                    disabled={!canOpenEditor}
                    className={
                      !canOpenEditor
                        ? "bg-gray-100 text-gray-500 border-gray-300 hover:bg-gray-100 hover:text-gray-500 cursor-not-allowed"
                        : ""
                    }
                  >
                    {startingNewOffer ? "Se pregătește…" : "Ofertă nouă"}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <Dialog open={offerEditorOpen} modal={!floatingEditor.enabled} onOpenChange={(open) => { if (!editorBusy) setOfferEditorOpen(open) }}>
          <DialogContent {...floatingEditor.contentProps} className="[&_[aria-invalid=true]]:border-red-500 flex max-h-[95vh] w-[calc(100%-2rem)] max-w-[1600px] min-h-0 flex-col gap-0 overflow-hidden p-0">
            <DialogHeader className={cn("min-w-0 shrink-0 space-y-2 border-b border-neutral-200/80 bg-neutral-50/50 px-5 py-4 text-left pr-10 sm:px-7 sm:py-5 sm:pr-12", floatingEditor.enabled && "cursor-move")}>
              <DialogTitle className="text-xl font-semibold tracking-tight text-neutral-900">Editor ofertă</DialogTitle>
              {sourceOfferVersion !== null ? (
                <p className="text-sm text-blue-800">
                  Ofertă nouă pornind de la V{sourceOfferVersion}. Salvarea sau emiterea creează o versiune nouă; oferta inițială rămâne în istoric.
                </p>
              ) : null}
              <p className="min-w-0 break-words text-sm leading-relaxed text-neutral-600">
                Destinatar:{" "}
                <span className="font-medium text-neutral-900">{primaryRecipientName || "—"}</span>{" "}
                <span className="rounded-md bg-neutral-100 px-1.5 py-0.5 font-mono text-xs text-neutral-700">
                  {primaryRecipientEmail || "—"}
                </span>
              </p>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-5 py-4 sm:px-7 sm:py-5">
              {offerEditorGrid}
            </div>
            <div className="shrink-0 border-t border-neutral-200 bg-neutral-50/90 px-5 py-3 sm:px-7 sm:py-4">
              {offerEditorFooter}
            </div>
          </DialogContent>
        </Dialog>

        {!isTechnician && offers.some((offer) => offer.status !== "DRAFT") ? (
          <OfferEvidencePanel mode="crm-opportunity" entityId={opportunityId} className="mb-4" />
        ) : null}

        <Dialog open={!isTechnician && Boolean(dossierOfferId)} onOpenChange={(open) => !open && setDossierOfferId(null)}>
          <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Dosar ofertă</DialogTitle>
            </DialogHeader>
            {dossierOfferId ? (
              <OfferEvidencePanel mode="crm-offer" entityId={dossierOfferId} title={`Dosar ofertă #${dossierOfferId.slice(0, 8)}`} />
            ) : null}
          </DialogContent>
        </Dialog>

        <div className="p-3 border rounded-md bg-white mb-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <p className="text-sm font-semibold text-neutral-900">Istoric oferte</p>
            {isTechnician ? (
              <Badge variant="outline" className="rounded-md">
                Read-only
              </Badge>
            ) : null}
          </div>
          {loading ? (
            <p className="text-sm text-neutral-500">Se încarcă ofertele...</p>
          ) : offers.length === 0 ? (
            <p className="text-sm text-neutral-500">Nu există oferte salvate.</p>
          ) : (
            <div className="space-y-2">
              {offers.map((offer) => {
                const status = formatOfferStatus(offer)
                return (
                  <div key={offer.id} className="rounded-lg border border-neutral-200 bg-neutral-50/50 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline">V{offer.version}</Badge>
                        <Badge
                          className={
                            status === "ACCEPTED"
                              ? "bg-emerald-600 text-white"
                              : status === "REJECTED"
                                ? "bg-rose-600 text-white"
                                : status === "EXPIRED"
                                  ? "bg-amber-600 text-white"
                                  : status === "SENT"
                                    ? "bg-blue-600 text-white"
                                    : "bg-neutral-700 text-white"
                          }
                        >
                          {status}
                        </Badge>
                        <span className="text-sm text-neutral-700">{offer.recipientEmail || "-"}</span>
                      </div>
                      <div className="flex items-center gap-1">
                        {offer.pdfUrl ? (
                          <>
                            <Button asChild size="icon" variant="ghost" className="h-8 w-8">
                              <a href={getCrmFileOpenUrl({ url: offer.pdfUrl, mime: offer.pdfMime || "application/pdf" })} target="_blank" rel="noreferrer">
                                <ExternalLink className="h-4 w-4" />
                              </a>
                            </Button>
                            <Button asChild size="icon" variant="ghost" className="h-8 w-8">
                              <a href={offer.pdfUrl} target="_blank" rel="noreferrer" download={offer.pdfFilename || `oferta_v${offer.version}.pdf`} onClick={isTechnician ? (event) => {
                                event.preventDefault()
                                void downloadTechnicianCrmFile("offer", offer.id, offer.pdfFilename || `oferta_v${offer.version}.pdf`).catch((error) => toast({ title: "Descărcarea a eșuat", description: error.message, variant: "destructive" }))
                              } : undefined}>
                                <Download className="h-4 w-4" />
                              </a>
                            </Button>
                          </>
                        ) : null}
                        {offer.responseCertifiedPdf?.storagePath ? (
                          <Button asChild size="icon" variant="ghost" className="h-8 w-8 text-emerald-700">
                            <a
                              href={`/api/crm/offers/${encodeURIComponent(offer.id)}/certified-pdf`}
                              target="_blank"
                              rel="noreferrer"
                              title="PDF dovadă"
                              onClick={isTechnician ? (event) => {
                                event.preventDefault()
                                void downloadTechnicianCrmFile("certified", offer.id, offer.responseCertifiedPdf?.filename || `dovada_v${offer.version}.pdf`).catch((error) => toast({ title: "Descărcarea a eșuat", description: error.message, variant: "destructive" }))
                              } : undefined}
                            >
                              <FileCheck2 className="h-4 w-4" />
                            </a>
                          </Button>
                        ) : null}
                        {offer.status === "DRAFT" ? (<>
                          <Button
                            size="sm"
                            variant="outline"
                            data-testid={`offer-load-draft-${offer.id}`}
                            onClick={() => loadOfferInEditor(offer)}
                            disabled={!canOpenEditor || savingDraft || issuingOffer}
                            className={editorUnavailable ? "cursor-not-allowed opacity-60" : ""}
                          >
                            Încarcă draft
                          </Button>
                          {!isTechnician ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-red-700 hover:text-red-800"
                              data-testid={`offer-delete-draft-${offer.id}`}
                              disabled={editorBusy}
                              onClick={() => void handleDeleteDraft(offer)}
                            >
                              {deletingDraftOfferId === offer.id ? "Se șterge…" : "Șterge draft"}
                            </Button>
                          ) : null}
                        </>) : (
                          !isTechnician && (<>
                            <Button
                              size="sm"
                              variant="outline"
                              data-testid={`offer-reuse-${offer.id}`}
                              onClick={() => loadOfferInEditor(offer)}
                              disabled={!canOpenEditor || savingDraft || issuingOffer}
                            >
                              Editează ca ofertă nouă
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => setDossierOfferId(offer.id)}>
                              Dosar
                            </Button>
                          </>)
                        )}
                      </div>
                    </div>
                    <p className="mt-1 text-sm text-neutral-500">
                      {offer.snapshot?.total?.toFixed?.(2) || Number(offer.snapshot?.total || 0).toFixed(2)} lei • {formatDateTime(offer.sentAt || offer.updatedAt || offer.createdAt)}
                    </p>
                    {offer.response?.reason ? <p className="mt-1 text-sm text-neutral-700">Motiv refuz: {offer.response.reason}</p> : null}
                    <ClientInfoText value={offer.response?.additionalInfo} className="mt-1 text-sm text-neutral-700" />
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </Panel>
  )
}
