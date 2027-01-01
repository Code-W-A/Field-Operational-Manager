"use client"

import { revisionSectionsForSheet, revisionChecksVerified, romanianWorkDate, romanianWorkTime } from "@/packages/fom-domain";

import { technicianCommand, technicianFile } from "@/lib/technician/client"
import { subscribeRevisionChecklistFromRoot } from "@/lib/revisions/checklist"
import { useStableCallback } from "@/lib/utils/hooks"
import { useEffect, useMemo, useRef, useState } from "react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Input } from "@/components/ui/input"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Loader2, Save, Image as ImageIcon, Plus, Trash2, MessageSquare, X } from "lucide-react"
import { deleteRevisionPhoto, getRevisionDoc, subscribeRevisionDoc, upsertRevisionDoc, uploadRevisionPhoto } from "@/lib/firebase/revisions"
import type { RevisionPhotoMeta } from "@/lib/firebase/revisions"
import type { RevisionChecklist, RevisionChecklistSection, RevisionChecklistItem } from "@/types/revision"
import { useAuth } from "@/contexts/AuthContext"
import { QRCodeScanner } from "@/components/qr-code-scanner"
import { getLucrareById, getClienti, updateLucrare } from "@/lib/firebase/firestore"
import { useToast } from "@/hooks/use-toast"
import { useRouter } from "next/navigation"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { formatUiDate, formatTime } from "@/lib/utils/time-format"
import { createClientIndex } from "@/lib/client-work-links"
import { isContactSyncEligible, resolveTicketLocation } from "@/firebase-functions/src/client-ticket-sync"

type Props = {
  workId: string
  equipmentId: string
  equipmentName?: string
  checklistRootId?: string
  onUnsavedChanges?: (hasChanges: boolean) => void
  onSaved?: () => void
  onSaveDraftRef?: (saveFn: () => Promise<boolean>) => void
}

type ItemState = "functional" | "nefunctional" | "na"
const checklistIdentity = (sections: RevisionChecklistSection[]) => JSON.stringify(sections.map(s => ({id:s.id,title:s.title,showTitle:s.showTitle || false,items:s.items.map(i=>({id:i.id,label:i.label}))})))

export function RevisionOperationsSheet({ workId, equipmentId, equipmentName, checklistRootId, onUnsavedChanges, onSaveDraftRef, onSaved }: Props) {
  const { userData } = useAuth()
  // Show the saved name even when it happens to equal the internal QR code.
  const displayEquipmentName = equipmentName?.trim() || "Denumire echipament lipsă"
  const { toast } = useToast()
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [sections, setSections] = useState<RevisionChecklistSection[]>([])
  const [values, setValues] = useState<Record<string, ItemState | undefined>>({})
  const [obs, setObs] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedPhotos, setSelectedPhotos] = useState<File[]>([])
  const [photoPreviewUrls, setPhotoPreviewUrls] = useState<string[]>([])
  const [existingPhotos, setExistingPhotos] = useState<RevisionPhotoMeta[]>([])
  const [photoToDelete, setPhotoToDelete] = useState<RevisionPhotoMeta | null>(null)
  const [deletingPhoto, setDeletingPhoto] = useState(false)
  const [photoDeleteError, setPhotoDeleteError] = useState<string | null>(null)
  const photoDeletionLock = useRef(false)
  // QR validation gating
  const [expectedCode, setExpectedCode] = useState<string | undefined>(undefined)
  const [expectedClient, setExpectedClient] = useState<string | undefined>(undefined)
  const [expectedLocation, setExpectedLocation] = useState<string | undefined>(undefined)
  const [verified, setVerified] = useState(false)
  const [loadingGate, setLoadingGate] = useState(true)
  const [associationValid, setAssociationValid] = useState(false)
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false)
  const [initialValues, setInitialValues] = useState<Record<string, ItemState | undefined>>({})
  const [initialObs, setInitialObs] = useState<Record<string, string>>({})
  const [finalObservations, setFinalObservations] = useState("")
  const [initialFinalObservations, setInitialFinalObservations] = useState("")
  const [equipmentTimes, setEquipmentTimes] = useState<Record<
    string,
    { startIso?: string; endIso?: string; durationMinutes?: number; durationText?: string }
  >>({})
  // Dialog states
  const [addDialogOpen, setAddDialogOpen] = useState(false)
  const [obsDialogOpen, setObsDialogOpen] = useState(false)
  const [dialogSectionId, setDialogSectionId] = useState<string | null>(null)
  const [dialogItemId, setDialogItemId] = useState<string | null>(null)
  const [dialogItemLabel, setDialogItemLabel] = useState("")
  const [dialogItemObs, setDialogItemObs] = useState("")

  const [initialSectionIdentity, setInitialSectionIdentity] = useState("[]")
  const saveLock = useRef(false)
  const verificationLock = useRef(false)
  const verificationConfirmed = useRef(false)
  const [checklistChanged, setChecklistChanged] = useState(false)
  const editorDirty = useRef(false)
  editorDirty.current = checklistIdentity(sections) !== initialSectionIdentity || JSON.stringify(values) !== JSON.stringify(initialValues) || JSON.stringify(obs) !== JSON.stringify(initialObs) || finalObservations.trim() !== initialFinalObservations.trim() || selectedPhotos.length > 0

  // Join two complete snapshots; never subscribe repeatedly or overwrite an edited form.
  useEffect(() => {
    let checklist: RevisionChecklist | undefined
    let existing: Awaited<ReturnType<typeof getRevisionDoc>> | undefined
    let initialized = false
    let structure = ""
    setLoading(true)
    verificationLock.current = false
    verificationConfirmed.current = false
    setChecklistChanged(false)
    const apply = () => {
      // Photos synchronize independently, even while checklist/observations have a local draft.
      if (existing !== undefined) setExistingPhotos(existing?.photos || [])
      if (!checklist || existing === undefined) return
      const base = revisionSectionsForSheet(existing?.sections, checklist.sections)
      const nextStructure = checklistIdentity(base)
      if (initialized && (editorDirty.current || saveLock.current)) {
        if (structure !== nextStructure && !saveLock.current) {
          setChecklistChanged(true)
          setError("Checklistul a fost actualizat. Datele introduse sunt păstrate. Reîncarcă fișa înainte de salvare.")
        }
        if (existing?.qrVerified) setVerified(true)
        return
      }
      structure = nextStructure
      initialized = true
      setSections(base)
      setInitialSectionIdentity(nextStructure)
      const states: Record<string, ItemState> = {}, notes: Record<string, string> = {}
      for (const section of existing?.sections || []) for (const item of section.items) {
        if (item.state) states[item.id] = item.state
        if (item.obs) notes[item.id] = item.obs
      }
      setValues(states); setInitialValues(states)
      setObs(notes); setInitialObs(notes)
      const final = String(existing?.finalObservations || "")
      setFinalObservations(final); setInitialFinalObservations(final)
      if (existing?.qrVerified) setVerified(true)
      setLoading(false)
    }
    const revisionUnsub = subscribeRevisionDoc(workId, equipmentId, doc => { existing = doc; apply() })
    const checklistUnsub = checklistRootId
      ? subscribeRevisionChecklistFromRoot(checklistRootId, value => { checklist = value; apply() })
      : (() => { checklist = {version:"missing-root", sections:[], states:["Functional","Nefunctional"]}; apply(); return () => {} })()
    return () => { revisionUnsub(); checklistUnsub() }
  }, [workId, equipmentId, checklistRootId])

  // Resolve expected QR metadata (client, location, equipment code) for gating
  useEffect(() => {
    const loadGate = async () => {
      try {
        setLoadingGate(true)
        const work = await getLucrareById(workId)
        if (work) {
          const historical = !isContactSyncEligible(work)
          setExpectedClient(historical ? work.client : undefined)
          setExpectedLocation(historical ? work.locatie : undefined)
          setAssociationValid(historical)
          setEquipmentTimes((work as any)?.revisionEquipmentTimes || {})
          try {
            const clients = await getClienti()
            const client = createClientIndex(clients).resolve(work)
            const loc = client ? resolveTicketLocation(client, work) : null
            if (client && loc) {
              setExpectedClient(String(client.nume || ""))
              setExpectedLocation(String(loc.nume || ""))
              setAssociationValid(true)
            }
            const eq =
              loc?.echipamente?.find((e: any) => String(e.id) === String(equipmentId)) ||
              loc?.echipamente?.find((e: any) => String(e.cod) === String(equipmentId))
            if (eq?.cod) setExpectedCode(eq.cod)
            // If the revision doc already captured equipmentName and no code, still allow scan to check only client/location
          } catch {}
        }
      } finally {
        setLoadingGate(false)
      }
    }
    loadGate()
  }, [workId, equipmentId])

  const allCompleted = useMemo(() => {
    const allIds = sections.flatMap((s) => s.items.map((i) => i.id))
    return allIds.length > 0 && allIds.every((id) => values[id])
  }, [sections, values])
  const allVerified = revisionChecksVerified(sections.map(section => ({
    ...section, items: section.items.map(item => ({ ...item, state: values[item.id] })),
  })))
  const hasChecklistItems = useMemo(() => sections.some((s) => (s.items?.length || 0) > 0), [sections])
  const checklistEmptyMessage = useMemo(() => {
    if (hasChecklistItems) return null
    if (!checklistRootId) return "Nu există fișă de operațiuni configurată pentru acest echipament."
    return "Fișa selectată nu conține puncte de control."
  }, [hasChecklistItems, checklistRootId])

  // Detect unsaved changes
  useEffect(() => {
    const valuesChanged = JSON.stringify(values) !== JSON.stringify(initialValues)
    const obsChanged = JSON.stringify(obs) !== JSON.stringify(initialObs)
    const finalChanged = finalObservations.trim() !== initialFinalObservations.trim()
    const hasChanges = valuesChanged || obsChanged || finalChanged || checklistIdentity(sections) !== initialSectionIdentity || selectedPhotos.length > 0
    setHasUnsavedChanges(hasChanges)
    onUnsavedChanges?.(hasChanges)
  }, [values, obs, finalObservations, initialValues, initialObs, initialFinalObservations, sections, initialSectionIdentity, selectedPhotos.length, onUnsavedChanges])

  // Provide save draft function to parent
  useEffect(() => {
    onSaveDraftRef?.(handleSaveDraft)
  }, [onSaveDraftRef])

  const overallState: ItemState | undefined = useMemo(() => {
    if (!allCompleted) return undefined
    return sections.every(section => section.items.every(item => values[item.id] === "functional")) ? "functional" : "nefunctional"
  }, [allCompleted, sections, values])

  // Set end time and duration when all items completed (first time)
  useEffect(() => {
    const persistEndIfNeeded = async () => {
      if (userData?.role === "tehnician" || !verified || !allCompleted) return
      try {
        const work = await getLucrareById(workId)
        if (work?.tipLucrare !== "Revizie") return
        const times = { ...((work as any)?.revisionEquipmentTimes || {}) }
        const existing = times[equipmentId] || {}
        if (existing.endIso || !existing.startIso) {
          setEquipmentTimes(times)
          return
        }
        const end = new Date()
        const start = new Date(existing.startIso)
        const ms = Math.max(0, end.getTime() - start.getTime())
        const minutes = Math.floor(ms / 60000)
        const hours = Math.floor(minutes / 60)
        const mins = minutes % 60
        times[equipmentId] = {
          ...existing,
          endIso: end.toISOString(),
          durationMinutes: minutes,
          durationText: `${hours}h ${mins}m`,
        }
        await updateLucrare(workId, { revisionEquipmentTimes: times } as any)
        setEquipmentTimes(times)
        console.log("✅ Durată echipament salvată", { equipmentId, ...times[equipmentId] })
      } catch (e) {
        console.error("Eroare la salvarea duratei pe echipament:", e)
      }
    }
    void persistEndIfNeeded()
  }, [verified, allCompleted, workId, equipmentId])

  // Derive previews from the actual selection so asynchronous reads cannot reorder them.
  useEffect(() => {
    const urls = selectedPhotos.map(file => URL.createObjectURL(file))
    setPhotoPreviewUrls(urls)
    return () => urls.forEach(url => URL.revokeObjectURL(url))
  }, [selectedPhotos])

  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const incoming = Array.from(e.target.files || [])
    e.currentTarget.value = ""
    if (!incoming.length || saveLock.current) return
    const availableSlots = Math.max(0, 4 - existingPhotos.length - selectedPhotos.length)
    const toAdd = incoming.slice(0, availableSlots)
    if (incoming.length > availableSlots) {
      toast({
        title: "Limită depășită",
        description: `Puteți păstra maximum 4 fotografii în total. Aveți ${existingPhotos.length} existente și ${selectedPhotos.length} noi; mai puteți adăuga ${availableSlots}.`,
        variant: "destructive",
      })
    }
    setSelectedPhotos(prev => [...prev, ...toAdd].slice(0, 4))
  }

  const handleRemovePhoto = (index: number) => {
    if (saveLock.current) return
    setSelectedPhotos(prev => prev.filter((_, i) => i !== index))
  }

  const handleDeleteSavedPhoto = async () => {
    if (!photoToDelete || photoDeletionLock.current || saveLock.current) return
    photoDeletionLock.current = true
    setDeletingPhoto(true)
    setPhotoDeleteError(null)
    try {
      await deleteRevisionPhoto(workId, equipmentId, photoToDelete.path)
      setExistingPhotos(photos => photos.filter(photo => photo.path !== photoToDelete.path))
      setPhotoToDelete(null)
      toast({ title: "Fotografie ștearsă", description: "Fotografia a fost eliminată din revizie." })
    } catch (error) {
      // Keep the target for retry even if Firestore removal succeeded before Storage failed.
      setPhotoDeleteError(error instanceof Error ? error.message : "Fotografia nu a putut fi ștearsă. Reîncearcă.")
    } finally {
      photoDeletionLock.current = false
      setDeletingPhoto(false)
    }
  }

  // Open add dialog
  const openAddDialog = (sectionId: string) => {
    setDialogSectionId(sectionId)
    setDialogItemLabel("")
    setAddDialogOpen(true)
  }

  // Open observation dialog
  const openObsDialog = (itemId: string) => {
    setDialogItemId(itemId)
    
    // Find item label
    const section = sections.find((s) => s.items.some((i) => i.id === itemId))
    const item = section?.items.find((i) => i.id === itemId)
    
    setDialogItemLabel(item?.label || item?.name || "")
    setDialogItemObs(obs[itemId] || "")
    setObsDialogOpen(true)
  }

  // Handle checkbox change
  const handleCheckboxChange = (itemId: string, checked: boolean) => {
    setValues((prev) => ({ ...prev, [itemId]: checked ? "functional" : "nefunctional" }))
  }

  // Save from add dialog
  const handleSaveAddDialog = () => {
    if (!dialogItemLabel.trim() || !dialogSectionId) return
    
    const newItem: RevisionChecklistItem = {
      id: `manual-${crypto.randomUUID()}`,
      name: dialogItemLabel.trim(),
      label: dialogItemLabel.trim(),
      order: 999,
    }
    
    setSections((prev) =>
      prev.map((s) =>
        s.id === dialogSectionId
          ? { ...s, items: [...s.items, newItem] }
          : s
      )
    )
    
    setAddDialogOpen(false)
    setDialogItemLabel("")
    setDialogSectionId(null)
  }

  // Save from observation dialog
  const handleSaveObsDialog = () => {
    if (!dialogItemId) return
    
    setObs((prev) => ({ ...prev, [dialogItemId]: dialogItemObs.trim() }))
    
    setObsDialogOpen(false)
    setDialogItemId(null)
    setDialogItemLabel("")
    setDialogItemObs("")
  }

  // Remove manual item
  const handleRemoveItem = (itemId: string) => {
    if (!window.confirm("Ștergi acest punct de control?")) return
    
    setSections((prev) =>
      prev.map((s) => ({
        ...s,
        items: s.items.filter((i) => i.id !== itemId),
      }))
    )
    // Clean up state
    setValues((prev) => {
      const newValues = { ...prev }
      delete newValues[itemId]
      return newValues
    })
    setObs((prev) => {
      const newObs = { ...prev }
      delete newObs[itemId]
      return newObs
    })
  }

  const ensureEquipmentDuration = async () => {
    const work = await getLucrareById(workId)
    if (work?.tipLucrare !== "Revizie") return null

    const times = { ...((work as any)?.revisionEquipmentTimes || {}) }
    const existing = times[equipmentId] || {}
    const end = existing.endIso ? new Date(existing.endIso) : new Date()
    const start = existing.startIso ? new Date(existing.startIso) : end
    const ms = Math.max(0, end.getTime() - start.getTime())
    const minutes = Math.floor(ms / 60000)
    const hours = Math.floor(minutes / 60)
    const mins = minutes % 60

    times[equipmentId] = {
      ...existing,
      startIso: existing.startIso || start.toISOString(),
      endIso: existing.endIso || end.toISOString(),
      durationMinutes: existing.durationMinutes ?? minutes,
      durationText: existing.durationText || `${hours}h ${mins}m`,
    }

    await updateLucrare(workId, { revisionEquipmentTimes: times } as any)
    setEquipmentTimes(times)
    return times[equipmentId]
  }

  const handleSave = async () => {
    if (saveLock.current || photoDeletionLock.current || checklistChanged) return
    if (!allCompleted) {
      setError("Completați starea pentru toate punctele de control.")
      toast({
        title: "⚠️ Formular incomplet",
        description: "Completați starea pentru toate punctele de control înainte de a salva.",
        variant: "destructive",
        duration: 6000, // 6 secunde
      })
      return
    }
    setError(null)
    setSaving(true)
    saveLock.current = true
    try {
      console.log("🔄 Începe salvarea reviziei pentru:", { workId, equipmentId, equipmentName })
      
      // Map back states/obs into sections
      const payloadSections = sections.map((s) => ({
        ...s,
        items: s.items.map((it) => ({
          ...it,
          state: values[it.id]!,
          obs: obs[it.id] || "",
        })),
      }))
      
      if (userData?.role === "tehnician") {
        const photos = [...existingPhotos]
        for (const file of selectedPhotos) photos.push(await technicianFile(file, workId))
        await technicianCommand("revision.save", workId, { equipmentId, sections: payloadSections, finalObservations: finalObservations.trim(), photos })
      } else {
      console.log("📝 Pas 1: Salvare document revizie...")
      const savedEquipmentTime = await ensureEquipmentDuration()
      await upsertRevisionDoc(workId, equipmentId, {
        equipmentId,
        equipmentName,
        sections: payloadSections,
        finalObservations: finalObservations.trim() || "",
        overallState,
        completedAt: new Date().toISOString(),
        completedBy: userData?.uid || "unknown",
        qrVerified: verified,
        ...(savedEquipmentTime ? { durationText: savedEquipmentTime.durationText, durationMinutes: savedEquipmentTime.durationMinutes } : {}),
      })
      console.log("✅ Pas 1 completat: Document revizie salvat")
      
      // Mark equipment as done in lucrare (update nested path to avoid overwriting other statuses)
      console.log("📝 Pas 2: Marcare echipament ca done în tichet...")
      await updateLucrare(
        workId,
        {
          [`revision.equipmentStatus.${equipmentId}`]: "done",
        } as any,
        userData?.uid,
        userData?.displayName || userData?.email || "Utilizator"
      )
      console.log("✅ Pas 2 completat: Echipament marcat ca done")
      
      // Upload ALL photos (no limit)
      console.log(`📝 Pas 3: Încărcare ${selectedPhotos.length} fotografii...`)
      for (const f of selectedPhotos) {
        console.log(`  📸 Încărcare: ${f.name}`)
        await uploadRevisionPhoto(workId, equipmentId, f, userData?.uid || "unknown")
      }
      console.log("✅ Pas 3 completat: Fotografii încărcate")
      
      }
      setSelectedPhotos([])
      setPhotoPreviewUrls([])
      
      // Reset unsaved changes flag
      setInitialSectionIdentity(checklistIdentity(sections))
      setInitialValues({...values})
      setInitialObs({...obs})
      setInitialFinalObservations(finalObservations.trim())
      setHasUnsavedChanges(false)
      onUnsavedChanges?.(false)
      
      // Success toast
      toast({
        title: "✅ Revizie salvată cu succes!",
        description: `Fișa de operațiuni pentru ${displayEquipmentName} a fost completată.`,
      })
      
      if (onSaved) onSaved()
      else router.replace(`/dashboard/lucrari/${encodeURIComponent(workId)}`)
    } catch (error: any) {
      console.error("❌ Eroare la salvarea reviziei:", error)
      console.error("Stack trace:", error?.stack)
      console.error("Error details:", {
        message: error?.message,
        code: error?.code,
        name: error?.name,
        toString: error?.toString?.(),
      })
      
      const errorMessage = error?.message || error?.code || error?.toString() || "Eroare necunoscută"
      if (/checklist|structura secțiunilor/i.test(errorMessage)) {
        setError("Checklistul a fost actualizat sau nu mai este disponibil. Datele introduse sunt păstrate. Reîncarcă fișa înainte de salvare.")
      }
      toast({
        title: "❌ Eroare la salvare",
        description: `Nu s-a putut salva fișa de operațiuni.\n\nDetalii: ${errorMessage}`,
        variant: "destructive",
        duration: 8000, // 8 secunde
      })
    } finally {
      setSaving(false)
      saveLock.current = false
    }
  }

  // Save draft (partial save without completion)
  const handleSaveDraft = useStableCallback(async () => {
    if (saveLock.current || photoDeletionLock.current || checklistChanged) return false
    setError(null)
    setSaving(true)
    saveLock.current = true
    try {
      const payloadSections = sections.map((s) => ({
        ...s,
        items: s.items.map(({ state: _previousState, ...it }: RevisionChecklistItem & { state?: ItemState }) => ({
          ...it,
          ...(values[it.id] ? { state: values[it.id] } : {}),
          obs: obs[it.id] || "",
        })),
      }))
      const photos = [...existingPhotos]
      if (userData?.role === "tehnician") {
        for (const file of selectedPhotos) photos.push(await technicianFile(file, workId))
        await technicianCommand("revision.save", workId, { equipmentId, draft: true, sections: payloadSections, finalObservations: finalObservations.trim(), photos })
      } else {
        await upsertRevisionDoc(workId, equipmentId, {
          equipmentId,
          equipmentName,
          sections: payloadSections,
          finalObservations: finalObservations.trim() || "",
          qrVerified: verified,
        }, { draft: true })
        for (const file of selectedPhotos) {
          const photo = await uploadRevisionPhoto(workId, equipmentId, file, userData?.uid || "unknown")
          photos.push(photo)
          // Keep successful uploads on a later failure; retry only pending files.
          setExistingPhotos(current => current.some(p => p.path === photo.path) ? current : [...current, photo])
          setSelectedPhotos(pending => pending.filter(f => f !== file))
          setPhotoPreviewUrls(previews => previews.slice(1))
        }
      }
      setSelectedPhotos([])
      setPhotoPreviewUrls([])

      // Reset unsaved changes flag
      setInitialSectionIdentity(checklistIdentity(sections))
      setInitialValues({...values})
      setInitialObs({...obs})
      setInitialFinalObservations(finalObservations.trim())
      setHasUnsavedChanges(false)
      onUnsavedChanges?.(false)
      
      toast({
        title: "💾 Progres salvat",
        description: "Modificările au fost salvate. Poți continua mai târziu.",
        duration: 3000,
      })
      
      return true
    } catch (e: any) {
      console.error("Error saving draft:", e)
      const errorMessage = e?.message || e?.toString() || "Eroare necunoscută"
      if (/checklist|structura secțiunilor/i.test(errorMessage)) {
        setError("Checklistul a fost actualizat sau nu mai este disponibil. Datele introduse sunt păstrate. Reîncarcă fișa înainte de salvare.")
      }
      toast({
        title: "❌ Eroare la salvare progres",
        description: `Nu s-a putut salva progresul.\n\nDetalii: ${errorMessage}`,
        variant: "destructive",
        duration: 8000, // 8 secunde
      })
      return false
    } finally {
      setSaving(false)
      saveLock.current = false
    }
  })

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin mr-2" />
        Se încarcă fișa de operațiuni…
      </div>
    )
  }

  return (
    <Card className={`border-0 sm:border ${verified && allVerified ? "bg-green-50 border-green-300" : ""}`}>
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">Fișa de operațiuni – {displayEquipmentName}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 px-2 pb-3 sm:px-3">
        <fieldset disabled={saving} className="min-w-0 space-y-3 border-0 p-0">
        {/* QR validation gate */}
        {!verified && (
          <Alert className="bg-slate-50 border-slate-300">
            <div className="space-y-4">
              {loadingGate ? (
                <div className="flex items-center text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  Pregătim validarea QR…
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <h3 className="font-semibold text-base text-slate-900">
                      🔒 Scanare QR necesară
                    </h3>
                    <p className="text-sm text-slate-700">
                      Pentru a putea completa fișa de operațiuni, trebuie mai întâi să scanați codul QR al echipamentului. 
                      Acest pas asigură că lucrați pe echipamentul corect.
                    </p>
                  </div>
                  
                  <div className="p-3 bg-white rounded-md border border-slate-200 shadow-sm">
                    <div className="text-xs text-slate-600 space-y-1">
                      <div><strong>Client:</strong> {expectedClient || "—"}</div>
                      <div><strong>Locație:</strong> {expectedLocation || "—"}</div>
                    </div>
                  </div>

                  {!associationValid ? <p role="alert" className="text-sm text-amber-800">Clientul sau locația nu poate fi identificată sigur. Corectați asocierea din tichet înainte de scanare.</p> : <QRCodeScanner
                    expectedEquipmentCode={expectedCode}
                    expectedLocationName={expectedLocation}
                    expectedClientName={expectedClient}
                    workId={workId}
                    onVerificationComplete={async (ok) => {
                      if (ok) {
                        if (userData?.role === "tehnician") {
                          if (verificationLock.current || verificationConfirmed.current) return
                          verificationLock.current = true
                          try {
                            await technicianCommand("verify", workId, { code: String(expectedCode || ""), equipmentId })
                            verificationConfirmed.current = true
                            setVerified(true)
                          } catch (error) {
                            setVerified(false)
                            toast({ title: "Verificare eșuată", description: error instanceof Error ? error.message : "Operația a eșuat.", variant: "destructive" })
                          } finally { verificationLock.current = false }
                          return
                        }
                        setVerified(true)
                        // Save QR verification status to revision doc
                        try {
                          await upsertRevisionDoc(workId, equipmentId, {
                            equipmentId,
                            equipmentName,
                            qrVerified: true,
                            qrVerifiedAt: new Date().toISOString(),
                            qrVerifiedBy: userData?.uid || "unknown",
                          })
                        } catch (e) {
                          console.error("Error saving QR verification:", e)
                        }

                        // Set timpSosire for Revizie works if absent (use first QR scan as arrival)
                        try {
                          const work = await getLucrareById(workId)
                          if (work?.tipLucrare === "Revizie") {
                            const now = new Date()

                            // Per-echipament start
                            const times = { ...((work as any)?.revisionEquipmentTimes || {}) }
                            const existing = times[equipmentId] || {}
                            if (!existing.startIso) {
                              times[equipmentId] = {
                                ...existing,
                                startIso: now.toISOString(),
                              }
                              await updateLucrare(workId, { revisionEquipmentTimes: times } as any)
                              setEquipmentTimes(times)
                            }

                            // Global timpSosire (dacă lipsește)
                            if (!work?.timpSosire) {
                              const payload: any = {
                                timpSosire: now.toISOString(),
                                dataSosire: romanianWorkDate(now),
                                oraSosire: romanianWorkTime(now),
                              }
                              await updateLucrare(workId, payload)
                              console.log("✅ timpSosire set from first QR scan (revizie)", payload)
                            }
                          }
                        } catch (e) {
                          console.error("Eroare la setarea timpSosire pentru revizie:", e)
                        }
                      }
                    }}
                  />}
                </>
              )}
            </div>
          </Alert>
        )}
        
        {/* Mesaj de confirmare după scanare */}
        {verified && (
          <Alert className={allVerified ? "bg-green-50 border-green-300" : "bg-blue-50 border-blue-300"}>
            <div className={`flex flex-wrap items-center gap-2 ${allVerified ? "text-green-800" : "text-blue-800"}`} role="status">
              <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
              <span className="font-semibold">{allVerified ? "Toate punctele sunt bifate." : "Echipament verificat prin QR."}</span>
              <span className="text-sm">{allVerified ? "Salvați fișa pentru finalizare." : "Puteți completa fișa de operațiuni."}</span>
            </div>
          </Alert>
        )}

        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {/* Tabel puncte de control - optimizat mobile */}
        {checklistEmptyMessage ? (
          <Alert className="bg-slate-50 border-slate-300">
            <AlertDescription>{checklistEmptyMessage}</AlertDescription>
          </Alert>
        ) : (
          <div className={`${!verified ? "pointer-events-none opacity-60" : ""}`}>
            {sections.map((section) => (
              <div key={section.id} className="mb-3">
                {/* Header secțiune cu buton adaugă */}
                <div className="flex items-center justify-between bg-slate-100 px-2 py-1.5 rounded-t-lg border border-slate-300">
                  <h3 className="font-bold text-sm">{section.title || section.name}</h3>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => openAddDialog(section.id)}
                    className="h-7 w-7 p-0 hover:bg-slate-200"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </Button>
                </div>

                {/* Tabel items */}
                {section.items.length === 0 ? (
                  <div className="p-3 text-center text-xs text-muted-foreground border border-t-0 border-slate-300 rounded-b-lg">
                    Apasă + pentru a adăuga puncte de control
                  </div>
                ) : (
                  <div className="border border-t-0 border-slate-300 rounded-b-lg overflow-hidden">
                    <table className="w-full border-collapse text-sm">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200">
                          <th className="text-left p-2 font-semibold text-xs">Puncte de control</th>
                          <th className="text-center p-2 font-semibold text-xs w-20">Verificat</th>
                          <th className="text-left p-2 font-semibold text-xs min-w-[8rem] w-[28%]">Obs.</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {section.items.map((item) => {
                          const itemState = values[item.id]
                          const hasObs = obs[item.id]?.trim()
                          const isChecked = itemState === "functional"
                          // Bifat, apoi debifat: în fișa semnată apare cu X roșu, deci la fel și aici.
                          const isFaulty = itemState === "nefunctional"

                          return (
                            <tr key={item.id} className="hover:bg-slate-50">
                              <td className="p-2 align-top">
                                <div className="flex items-start gap-2">
                                  <span className="text-xs break-words leading-tight max-w-full">
                                    {item.label || item.name}
                                    {isFaulty && <span className="block text-red-600">Nefuncțional</span>}
                                  </span>
                                  {item.id.startsWith("manual-") && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => handleRemoveItem(item.id)}
                                      className="h-5 w-5 p-0 text-red-500 hover:text-red-700 hover:bg-red-50 flex-shrink-0"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </Button>
                                  )}
                                </div>
                              </td>
                              <td className="p-2 text-center align-top">
                                <div className="relative mx-auto mt-0.5 h-5 w-5">
                                  <Checkbox
                                    checked={isChecked}
                                    onCheckedChange={(checked) => handleCheckboxChange(item.id, checked === true)}
                                    className={`h-5 w-5 ${isFaulty ? "border-red-600" : ""}`}
                                  />
                                  {isFaulty && <X className="pointer-events-none absolute inset-0 m-auto h-4 w-4 text-red-600" />}
                                </div>
                              </td>
                              <td className="p-2 align-top min-w-[8rem] max-w-none">
                                <div className="flex flex-col items-stretch gap-1.5 text-left">
                                  {hasObs ? (
                                    <div className="text-xs whitespace-pre-wrap break-words text-slate-800">
                                      {obs[item.id]}
                                    </div>
                                  ) : null}
                                  <button
                                    type="button"
                                    onClick={() => openObsDialog(item.id)}
                                    className={`self-start text-xs font-medium px-2 py-1 rounded transition-colors ${
                                      hasObs ? "text-green-700 hover:bg-green-50" : "text-gray-700 hover:bg-gray-100"
                                    }`}
                                  >
                                    {hasObs ? "Editează obs." : "Obs."}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Galerie fotografii - max 4 */}
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs font-medium">
            <ImageIcon className="h-4 w-4" />
            <span>
              Fotografii: {existingPhotos.length} existente, {selectedPhotos.length} noi (max 4)
            </span>
          </div>

          {/* Galerie fotografii existente (salvate) */}
          {existingPhotos.length > 0 && (
            <div className="space-y-1">
              <div className="text-xs text-muted-foreground">Fotografii existente</div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                {existingPhotos.map((p, index) => (
                  <div key={p.path || index} className="relative group aspect-square rounded-lg overflow-hidden border-2 border-gray-200 bg-gray-50">
                    <img 
                      src={p.url} 
                      alt={p.fileName || `Foto ${index + 1}`} 
                      className="w-full h-full object-cover"
                    />
                    <button
                      type="button"
                      disabled={saving || deletingPhoto}
                      aria-label={`Șterge fotografia salvată ${index + 1}`}
                      onClick={() => { setPhotoDeleteError(null); setPhotoToDelete(p) }}
                      className="absolute top-1 right-1 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-red-600 text-white shadow-md hover:bg-red-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:opacity-50"
                    >
                      <Trash2 className="h-5 w-5" />
                    </button>
                    <div className="absolute bottom-0 left-0 right-0 bg-black/50 text-white text-xs p-1 text-center opacity-0 group-hover:opacity-100 transition-opacity">
                      {p.fileName || "fotografie"}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Grid cu preview-uri pentru fotografiile noi și buton adaugă */}
          <div className="space-y-1">
            {photoPreviewUrls.length > 0 && (
              <div className="text-xs text-muted-foreground">Fotografii noi (nesalvate încă)</div>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
              {photoPreviewUrls.map((url, index) => (
                <div key={index} className="relative group aspect-square rounded-lg overflow-hidden border-2 border-gray-200 bg-gray-50">
                  <img 
                    src={url} 
                    alt={`Preview ${index + 1}`}
                    className="w-full h-full object-cover"
                  />
                  <button
                    type="button"
                    disabled={saving}
                    aria-label={`Șterge fotografia ${index + 1}`}
                    onClick={() => handleRemovePhoto(index)}
                    className="absolute top-1 right-1 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-red-600 text-white shadow-md hover:bg-red-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:opacity-50"
                  >
                    <Trash2 className="h-5 w-5" />
                  </button>
                  <div className="absolute bottom-0 left-0 right-0 bg-black/50 text-white text-xs p-1 text-center opacity-0 group-hover:opacity-100 transition-opacity">
                    {selectedPhotos[index]?.name}
                  </div>
                </div>
              ))}
              
              {/* Buton adaugă poză */}
              <label className={`relative aspect-square rounded-lg border-2 border-dashed border-gray-300 bg-gray-50 hover:bg-gray-100 cursor-pointer transition-colors flex flex-col items-center justify-center gap-1 text-gray-500 hover:text-gray-700 ${!verified ? "pointer-events-none opacity-60" : ""}`}>
                <Plus className="h-6 w-6" />
                <span className="text-xs font-medium px-1 text-center">Adaugă</span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={handlePhotoSelect}
                  disabled={saving || !verified}
                  className="hidden"
                />
              </label>
            </div>
            
            {selectedPhotos.length > 0 && (
              <div className="text-xs text-muted-foreground">
                Folosiți coșul roșu pentru a șterge o fotografie.
              </div>
            )}
          </div>
        </div>

        <div
          className={`space-y-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3 sm:p-4 ${!verified ? "pointer-events-none opacity-60" : ""}`}
        >
          <div className="space-y-1.5">
            <Label htmlFor="final-observations" className="text-sm font-medium text-foreground">
              Observații
            </Label>
            <p className="text-xs text-muted-foreground">
              Observații generale despre operațiunile pe echipament. Pentru detalii per punct, folosiți coloana „Obs.” din tabel
              sau butonul de observații de pe rând.
            </p>
            <Textarea
              id="final-observations"
              value={finalObservations}
              onChange={(e) => setFinalObservations(e.target.value)}
              placeholder="Observații generale despre operațiunile efectuate…"
              className="min-h-[140px] text-base resize-y max-h-[min(70vh,28rem)]"
              rows={6}
              autoComplete="off"
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-1">
          <div className="text-xs text-muted-foreground">
            {checklistEmptyMessage ? (
              <span>Configurați fișa de operațiuni pentru a continua</span>
            ) : allCompleted ? (
              <span>✓ Toate completate</span>
            ) : (
              <span>Completați toate punctele</span>
            )}
          </div>
          <Button onClick={handleSave} disabled={!verified || !allCompleted || saving || deletingPhoto || checklistChanged} size="sm">
            {saving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Save className="h-4 w-4 mr-2" />}
            Salvează
          </Button>
        </div>
        </fieldset>
      </CardContent>

      <AlertDialog open={!!photoToDelete} onOpenChange={open => {
        if (!open && !photoDeletionLock.current) { setPhotoToDelete(null); setPhotoDeleteError(null) }
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Șterge fotografia?</AlertDialogTitle>
            <AlertDialogDescription>
              Fotografia va fi ștearsă imediat din fișa de revizie. Această acțiune nu poate fi anulată.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {photoDeleteError && <p role="alert" className="text-sm text-red-600">{photoDeleteError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingPhoto}>Renunță</AlertDialogCancel>
            <Button variant="destructive" disabled={deletingPhoto} onClick={handleDeleteSavedPhoto}>
              {deletingPhoto && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {deletingPhoto ? "Se șterge…" : photoDeleteError ? "Reîncearcă ștergerea" : "Șterge fotografia"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Dialog pentru adăugare punct de control */}
      <Dialog open={addDialogOpen} onOpenChange={setAddDialogOpen}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>Adaugă punct de control</DialogTitle>
            <DialogDescription>
              Adaugă un nou punct de control în această secțiune.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="item-name">Nume punct de control</Label>
              <Input
                id="item-name"
                placeholder="ex: Verificare senzor..."
                value={dialogItemLabel}
                onChange={(e) => setDialogItemLabel(e.target.value)}
                onKeyPress={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleSaveAddDialog()
                  }
                }}
                autoFocus
                className="text-base"
              />
            </div>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setAddDialogOpen(false)}>
              Anulează
            </Button>
            <Button type="button" onClick={handleSaveAddDialog} disabled={!dialogItemLabel.trim()}>
              Adaugă
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog pentru observații */}
      <Dialog open={obsDialogOpen} onOpenChange={setObsDialogOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="text-base flex items-center gap-2">
              <MessageSquare className="h-5 w-5" />
              Observații
            </DialogTitle>
            <DialogDescription>
              {dialogItemLabel}
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <Textarea
              id="obs-text"
              placeholder="Adaugă observații despre acest punct de control..."
              value={dialogItemObs}
              onChange={(e) => setDialogItemObs(e.target.value)}
              className="min-h-[160px] text-base resize-y max-h-[min(70vh,32rem)]"
              rows={8}
              autoFocus
            />
            <p className="text-xs text-muted-foreground mt-2">
              Textul este afișat integral în tabel; rândul crește pe înălțime. Butonul rămâne verde când există observații salvate.
            </p>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button 
              type="button" 
              variant="outline" 
              onClick={() => setObsDialogOpen(false)}
              className="flex-1 sm:flex-initial"
            >
              Anulează
            </Button>
            <Button 
              type="button" 
              onClick={handleSaveObsDialog}
              className="flex-1 sm:flex-initial"
            >
              <Save className="h-4 w-4 mr-2" />
              Salvează
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
