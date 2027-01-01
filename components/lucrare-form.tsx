"use client"
import { revisionReinterventionEquipment } from "@/lib/work-documents/reintervention-equipment"
import { installationCommentMaxLength, isInstallationV1 } from "@/types/installation"

import type React from "react"
import { freshReinterventionContact, resolveTicketLocation } from "@/firebase-functions/src/client-ticket-sync"
import { ticketContactSelectOptions } from "@/lib/ticket-contact-options"
import { useState, useEffect, useCallback, useImperativeHandle, forwardRef, useRef, useMemo } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { format, startOfDay, isBefore } from "date-fns"
import { ro } from "date-fns/locale"
import { AlertCircle, CalendarIcon, Check, ChevronsUpDown, LightbulbIcon, Loader2, Mail, Phone, Plus, Users } from "lucide-react"
import { useFirebaseCollection } from "@/hooks/use-firebase-collection"
import { orderBy, where, query, collection, onSnapshot, getDocs, getDoc, doc } from "firebase/firestore"
import type { Client, PersoanaContact, Locatie, Echipament } from "@/lib/firebase/firestore"
import { getClienti, getClientById } from "@/lib/firebase/firestore"
import { db } from "@/lib/firebase/config"
import { cn } from "@/lib/utils"
// Importăm componenta ContractSelect
import { ContractSelect } from "./contract-select"
// Importăm componenta ClientForm
import { ClientForm } from "./client-form"
import { FloatingWindow } from "@/components/ui/floating-window"
import { mayLeaveWindows } from "@/components/ui/unsaved-windows"
import { formatDateTime24, formatTime24, toDateSafe } from "@/lib/utils/time-format"
// Import the TimeSelector component
import { TimeSelector } from "./time-selector"
// Import our new CustomDatePicker component
import { CustomDatePicker } from "./custom-date-picker"
import { Card } from "@/components/ui/card"
import { Alert, AlertDescription } from "@/components/ui/alert"
// Înlocuim importul pentru componenta EquipmentSelect cu CustomEquipmentSelect
import { CustomEquipmentSelect } from "@/components/custom-equipment-select"
import { Input } from "@/components/ui/input"
import { toast } from "@/hooks/use-toast"
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes"
import { UnsavedChangesDialog } from "@/components/unsaved-changes-dialog"
// Adăugați aceste importuri la începutul fișierului
import { useNavigationPrompt } from "@/hooks/use-navigation-prompt"
import { NavigationPromptDialog } from "@/components/navigation-prompt-dialog"
import { useAuth } from "@/contexts/AuthContext"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { INVOICE_STATUS_OPTIONS, WORK_TYPE_OPTIONS, WORK_TYPES } from "@/lib/utils/constants"
import { getWorkStatusClass } from "@/lib/utils/status-classes"
import { validateWorkEquipmentForCreation } from "@/lib/utils/work-equipment-validation"
import {
  findRecentCompletedRevisionHits,
  RECENT_REVISION_BLOCK_DAYS,
  type RecentRevisionHit,
} from "@/lib/utils/revision-recent-lock"
import {
  SIMILAR_CAUSE_SCORE_THRESHOLD,
  filterRecentCompletedInterventions,
  getEquipmentLookupKeys,
  type RecentInterventionSuggestion,
} from "@/lib/utils/reintervention-suggestion"
// Adăugăm importurile pentru calcularea garanției
import { calculateWarranty, getWarrantyDisplayInfo, updateWorkOrderWarrantyInfo } from "@/lib/utils/warranty-calculator"
import { DynamicDialogFields } from "@/components/DynamicDialogFields"
import { useTargetList } from "@/hooks/use-settings"
import {
  primaryDisplayGroupId,
  sortTechnicianGroups,
  subscribeTechnicianGroups,
  type TechnicianGroup,
} from "@/lib/firebase/technician-groups"
import { isContractSuspended, SUSPENDED_CONTRACT_MESSAGE } from "@/lib/contracts/contract-status"

// Define the Lucrare type
interface Lucrare {
  dataEmiterii: string
  dataInterventie: string
  tipLucrare: string
  tehnicieni: string[]
  client: string
  locatie: string
  echipament: string
  descriere: string
  persoanaContact: string
  telefon: string
  // Backward-compatible IDs (new): help resolve live client/location data even if names change
  clientId?: string
  locationId?: string
  contactId?: string
  contactSync?: { clientId: string; values: Record<string, string>; conflicts: string[] }
  contactSelectionRequired?: boolean
  contactSelectionMessage?: string
  reinterventionEquipmentIds?: string[]
  // Cached recipient email used for offer/report sending (optional)
  persoanaContactEmail?: string
  statusLucrare: string
  statusFacturare: string
  contract?: string
  contractNumber?: string
  defectReclamat?: string
  defectReclamatHistory?: string[]
  persoaneContact?: PersoanaContact[]
  echipamentId?: string
  echipamentCod?: string
}

let hasLoggedFormSerializationError = false

function safeSerializeFormData(value: unknown) {
  try {
    const seen = new WeakSet<object>()
    return JSON.stringify(value, (_key, currentValue) => {
      if (typeof currentValue === "object" && currentValue !== null) {
        if (seen.has(currentValue)) return "[Circular]"
        seen.add(currentValue)
      }
      if (typeof currentValue === "function") return "[Function]"
      return currentValue
    })
  } catch (error) {
    if (!hasLoggedFormSerializationError) {
      hasLoggedFormSerializationError = true
      console.error("[TichetForm] Failed to serialize form state safely.", {
        error,
        topLevelKeys: value && typeof value === "object" ? Object.keys(value as Record<string, unknown>) : [],
      })
    }
    return "[UnserializableFormData]"
  }
}

export type ActiveWorkSummary = {
  id: string
  nrDisplay: string
  statusLucrare: string
  dataInterventie?: string
  tehnicieni?: string[]
}

// În componenta LucrareForm, actualizăm interfața LucrareFormProps pentru a include contractType
interface LucrareFormProps {
  isEdit?: boolean
  isReintervention?: boolean
  dataEmiterii: Date | undefined
  setDataEmiterii: (date: Date | undefined) => void
  dataInterventie: Date | undefined
  setDataInterventie: (date: Date | undefined) => void
  formData: {
    tipLucrare: string
    tehnicieni: string[]
    client: string
    locatie: string
    echipament: string
    descriere: string
    persoanaContact: string
    telefon: string
    statusLucrare: string
    statusFacturare: string
    contract?: string
    contractNumber?: string
    contractType?: string // Adăugăm tipul contractului
    defectReclamat?: string
    defectReclamatHistory?: string[]
    installationComment?: string
    persoaneContact?: PersoanaContact[]
    echipamentId?: string
    echipamentCod?: string
    customFields?: Record<string, any>
    equipmentIds?: string[]
    // Backward-compatible IDs (new): persisted on work docs to allow live lookup
    clientId?: string
    locationId?: string
    contactId?: string
    contactSync?: { clientId: string; values: Record<string, string>; conflicts: string[] }
    contactSelectionRequired?: boolean
    contactSelectionMessage?: string
    reinterventionEquipmentIds?: string[]
    clientInfo?: Record<string, any>
    persoanaContactEmail?: string
  }
  handleInputChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void
  handleSelectChange: (id: string, value: string) => void
  handleTehnicieniChange: (value: string) => void
  handleCustomChange?: (field: string, value: any) => void
  fieldErrors?: string[]
  setFieldErrors?: (errors: string[]) => void
  onSubmit?: (data: Partial<Lucrare> & { installationComment?: string }) => Promise<void>
  onCancel?: () => void
  initialData?: Lucrare | null
  onActiveWorkChange?: (count: number, equipmentName?: string, activeWorks?: ActiveWorkSummary[]) => void
  currentWorkOrderId?: string
  /** Keep the open ticket draft independent of live client updates. Explicit selections still apply. */
  preserveContactDraft?: boolean
}

// Define a ref type for the form
export interface LucrareFormRef {
  hasUnsavedChanges: () => boolean
  confirmClose: () => void
}

// Add the following to the LucrareForm component
export const LucrareForm = forwardRef<LucrareFormRef, LucrareFormProps>(
  (
    {
      isEdit = false,
      isReintervention = false,
      dataEmiterii,
      setDataEmiterii,
      dataInterventie,
      setDataInterventie,
      formData,
      handleInputChange,
      handleSelectChange,
      handleTehnicieniChange,
      handleCustomChange,
      fieldErrors = [],
      setFieldErrors,
      onSubmit,
      onCancel,
      initialData,
      onActiveWorkChange,
      currentWorkOrderId,
      preserveContactDraft = false,
    },
    ref,
  ) => {
    const protectContactDraft = isEdit && preserveContactDraft
    const isMultiEquipment = formData.tipLucrare === "Revizie" || (formData.tipLucrare === "Instalare" && (!isEdit || isInstallationV1(initialData)))
    const installationLockedIds: string[] = isInstallationV1(initialData) ? [...((initialData as any).installation.startedEquipmentIds || []), ...((initialData as any).installation.inheritedStartedEquipmentIds || [])] : []
    const installationStarted = installationLockedIds.length > 0
    const associationLocked = (isReintervention && !formData.contactSelectionRequired) || installationStarted
    const { userData } = useAuth()
    const userRole = userData?.role
    const isAdminOrDispatcher = userRole === "admin" || userRole === "dispecer"

    const [isAddClientDialogOpen, setIsAddClientDialogOpen] = useState(false)
    const [isEditClientDialogOpen, setIsEditClientDialogOpen] = useState(false)
    // Clientul din fereastra de editare rămâne același și dacă pe tichet se alege între timp altul.
    const [editedClient, setEditedClient] = useState<Client | null>(null)
    const [tehnicieni, setTehnicieni] = useState<any[]>([])
    const [technicianGroups, setTechnicianGroups] = useState<TechnicianGroup[]>([])
    const [loadingTehnicieni, setLoadingTehnicieni] = useState(true)
    const [technicianSelectOpen, setTechnicianSelectOpen] = useState(false)
    const [timeEmiterii, setTimeEmiterii] = useState<string>(
      dataEmiterii ? formatTime24(dataEmiterii) : formatTime24(new Date()),
    )
    const [timeInterventie, setTimeInterventie] = useState<string>(
      dataInterventie ? formatTime24(dataInterventie) : formatTime24(new Date()),
    )
    const [error, setError] = useState<string | null>(null)
    const [clientSearchTerm, setClientSearchTerm] = useState("")
    const [filteredClients, setFilteredClients] = useState<Client[]>([])
    const [isClientDropdownOpen, setIsClientDropdownOpen] = useState(false)
    const [clientActiveIndex, setClientActiveIndex] = useState<number>(-1)
    const clientListRef = useRef<HTMLDivElement>(null)
    const [formModified, setFormModified] = useState(false)
    const [isSubmitting, setIsSubmitting] = useState(false)
    const [showCloseAlert, setShowCloseAlert] = useState(false)
    const equipmentSelectRef = useRef<any>(null)

    // Dinamic: tipuri de lucrare din setări (works.create.workTypes)
    const { items: dynamicWorkTypes } = useTargetList("works.create.workTypes")

    // Track initial form state
    const [initialFormState, setInitialFormState] = useState({
      dataEmiterii,
      dataInterventie,
      formData: safeSerializeFormData(formData),
    })

    // Dacă suntem în editare și nu avem date setate în state, le preluăm din initialData
    useEffect(() => {
      if (!isEdit || !initialData) return

      if (!dataEmiterii) {
        const initialEmiterii = toDateSafe((initialData as any)?.dataEmiterii)
        if (initialEmiterii) {
          setDataEmiterii(initialEmiterii)
          setTimeEmiterii(formatTime24(initialEmiterii))
        }
      }

      if (!dataInterventie) {
        const initialInterventie = toDateSafe((initialData as any)?.dataInterventie)
        if (initialInterventie) {
          setDataInterventie(initialInterventie)
          setTimeInterventie(formatTime24(initialInterventie))
        }
      }
    }, [
      isEdit,
      initialData,
      dataEmiterii,
      dataInterventie,
      setDataEmiterii,
      setDataInterventie,
    ])

    // Use the unsaved changes hook
    const { showDialog, handleNavigation, confirmNavigation, cancelNavigation, pendingUrl } =
      useUnsavedChanges(formModified)

    const safeDate = (d?: Date) => (d && !isNaN(d.getTime()) ? d : undefined)
    const safeFormatUiDate = (d?: Date) => {
      if (!d || isNaN(d.getTime())) return "-"
      try {
        const { formatUiDate } = require("@/lib/utils/time-format")
        return formatUiDate(d)
      } catch {
        return "-"
      }
    }

    // Add state for controlling the popovers
    const [dateEmiteriiOpen, setDateEmiteriiOpen] = useState(false)
    const [dateInterventieOpen, setDateInterventieOpen] = useState(false)

    // Adăugăm state pentru clientul selectat
    const [selectedClient, setSelectedClient] = useState<Client | null>(null)

    // Adăugăm state pentru locația selectată
    const [selectedLocatie, setSelectedLocatie] = useState<Locatie | null>(null)
    const [locatii, setLocatii] = useState<Locatie[]>([])

    // Adăugăm state pentru persoanele de contact ale locației selectate
    const [persoaneContact, setPersoaneContact] = useState<PersoanaContact[]>([])

    // Adăugăm state pentru a controla vizibilitatea acordeonului
    const [showContactAccordion, setShowContactAccordion] = useState(false)

    // Adăugăm state pentru a stoca echipamentele disponibile pentru locația selectată
    const [availableEquipments, setAvailableEquipments] = useState<Echipament[]>([])

    // Adăugăm state pentru a urmări dacă echipamentele au fost încărcate
    const [equipmentsLoaded, setEquipmentsLoaded] = useState(false)

    // Adăugăm state pentru a urmări dacă am încercat să găsim echipamentul după nume
    const [triedFindByName, setTriedFindByName] = useState(false)

    // Adăugăm state pentru a urmări dacă am încercat să selectăm echipamentul
    const [triedSelectEquipment, setTriedSelectEquipment] = useState(false)

    // Adăugăm state pentru informațiile de garanție
    const [warrantyInfo, setWarrantyInfo] = useState<any>(null)

    const [selectedEquipment, setSelectedEquipment] = useState<Echipament | null>(null)

    // State pentru editarea echipamentului din cardul de garanție
    const [isEditEquipmentDialogOpen, setIsEditEquipmentDialogOpen] = useState(false)
    const [equipmentToEdit, setEquipmentToEdit] = useState<{ equipment: Echipament; locationIndex: number; equipmentIndex: number } | null>(null)

    // State pentru validarea echipamentelor duplicate
    const [existingWorkOnEquipment, setExistingWorkOnEquipment] = useState<ActiveWorkSummary[]>([])
    const [checkingEquipment, setCheckingEquipment] = useState(false)
    const [recentInterventionSourceWorks, setRecentInterventionSourceWorks] = useState<any[]>([])
    const [recentInterventionSuggestions, setRecentInterventionSuggestions] = useState<RecentInterventionSuggestion[]>([])
    const [checkingRecentInterventions, setCheckingRecentInterventions] = useState(false)
    const [recentRevisionHits, setRecentRevisionHits] = useState<Record<string, RecentRevisionHit>>({})
    const [loadingRecentRevisionHits, setLoadingRecentRevisionHits] = useState(false)

    useEffect(() => {
      if (!onActiveWorkChange) return
      const equipmentName = selectedEquipment?.nume || formData.echipament || ""
      onActiveWorkChange(existingWorkOnEquipment.length, equipmentName, existingWorkOnEquipment)
    }, [existingWorkOnEquipment, selectedEquipment?.nume, formData.echipament, onActiveWorkChange])

    // Revizie – filtrare și selecție multi-echipament
    const [equipSearch, setEquipSearch] = useState("")
    const selectedRevizieIds = (formData.equipmentIds || []) as string[]
    const initialRevizieKeys = useMemo(() => {
      if (!isEdit || !initialData) return new Set<string>()
      return new Set(
        (Array.isArray((initialData as any)?.equipmentIds) ? (initialData as any).equipmentIds : [])
          .map((id: any) => String(id || "").trim())
          .filter(Boolean),
      )
    }, [isEdit, initialData])
    const isExistingEditedRevisionEquipment = useCallback(
      (id: string) => {
        const cleanId = String(id || "").trim()
        if (!cleanId || !isEdit) return false
        if (initialRevizieKeys.has(cleanId)) return true
        const equipment = availableEquipments.find((item) => String(item?.id || "").trim() === cleanId)
        const code = String(equipment?.cod || "").trim()
        return Boolean(code && initialRevizieKeys.has(code))
      },
      [isEdit, initialRevizieKeys, availableEquipments],
    )
    const isRecentRevisionBlocked = useCallback(
      (id: string) => formData.tipLucrare === "Revizie" && Boolean(recentRevisionHits[id]) && !isExistingEditedRevisionEquipment(id),
      [recentRevisionHits, isExistingEditedRevisionEquipment, formData.tipLucrare],
    )
    const toggleEquipmentId = (id: string) => {
      if (!handleCustomChange) return
      const recentHit = recentRevisionHits[id]
      if (recentHit && isRecentRevisionBlocked(id)) {
        toast({
          title: "Revizie deja efectuată",
          description: `Echipamentul are revizie efectuată pe ${recentHit.dateLabel} (${recentHit.nrDisplay}). Blocarea este activă ${RECENT_REVISION_BLOCK_DAYS} zile.`,
          variant: "destructive",
        })
        return
      }
      if (isInstallationV1(initialData) && installationLockedIds.includes(id) && selectedRevizieIds.includes(id)) return
      const exists = selectedRevizieIds.includes(id)
      const next = exists ? selectedRevizieIds.filter((x) => x !== id) : [...selectedRevizieIds, id]
      handleCustomChange("equipmentIds", next)
    }
    const toggleAllEquipments = () => {
      if (!handleCustomChange) return
      if (!availableEquipments?.length) {
        handleCustomChange("equipmentIds", [])
        return
      }
      const allIds = availableEquipments
        .map((e) => e.id!)
        .filter((id) => Boolean(id) && !isRecentRevisionBlocked(id))
      const isAll = allIds.every((id) => selectedRevizieIds.includes(id))
      const retained = installationLockedIds
      handleCustomChange("equipmentIds", isAll ? retained : Array.from(new Set([...allIds, ...retained])))
    }

    const revisionEquipmentRefs = useMemo(
      () =>
        (availableEquipments || [])
          .map((equipment) => ({
            id: String(equipment?.id || "").trim(),
            cod: String(equipment?.cod || "").trim(),
            name: String(equipment?.nume || "").trim(),
          }))
          .filter((equipment) => equipment.id),
      [availableEquipments],
    )

    useEffect(() => {
      if (formData.tipLucrare !== "Revizie" || revisionEquipmentRefs.length === 0) {
        setRecentRevisionHits({})
        setLoadingRecentRevisionHits(false)
        return
      }

      let cancelled = false
      setLoadingRecentRevisionHits(true)
      findRecentCompletedRevisionHits({
        equipmentRefs: revisionEquipmentRefs,
        clientId: formData.clientId,
        clientName: formData.client,
        locationId: formData.locationId,
        locationName: formData.locatie,
        excludeWorkId: currentWorkOrderId,
      })
        .then((hits) => {
          if (cancelled) return
          setRecentRevisionHits(hits)
        })
        .catch((error) => {
          if (cancelled) return
          console.warn("Nu s-au putut încărca reviziile recente pentru echipamente:", error)
          setRecentRevisionHits({})
        })
        .finally(() => {
          if (!cancelled) setLoadingRecentRevisionHits(false)
        })

      return () => {
        cancelled = true
      }
    }, [
      formData.tipLucrare,
      formData.clientId,
      formData.client,
      formData.locationId,
      formData.locatie,
      revisionEquipmentRefs,
      currentWorkOrderId,
    ])

    useEffect(() => {
      if (formData.tipLucrare !== "Revizie" || !handleCustomChange) return
      const selected = (formData.equipmentIds || []) as string[]
      if (selected.length === 0) return
      const allowed = selected.filter((id) => !isRecentRevisionBlocked(id))
      if (allowed.length !== selected.length) {
        handleCustomChange("equipmentIds", allowed)
      }
    }, [formData.tipLucrare, formData.equipmentIds, isRecentRevisionBlocked, handleCustomChange])

    // Expose methods to parent component via ref
    useImperativeHandle(ref, () => ({
      hasUnsavedChanges: () => formModified,
      confirmClose: () => {
        if (onCancel) {
          onCancel()
        }
      },
    }))

    // Dacă tipul este Revizie, golim câmpurile de echipament single-select ca să nu conteze
    useEffect(() => {
      if (isMultiEquipment) {
        if (formData.echipament || formData.echipamentId || formData.echipamentCod) {
          handleSelectChange("echipament", "")
          if (handleCustomChange) {
            handleCustomChange("echipamentId", "")
            handleCustomChange("echipamentCod", "")
          }
        }
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [formData.tipLucrare])
    // Check if form has been modified
    useEffect(() => {
      const currentState = {
        dataEmiterii,
        dataInterventie,
        formData: safeSerializeFormData(formData),
      }

      const hasChanged =
        currentState.dataEmiterii !== initialFormState.dataEmiterii ||
        currentState.dataInterventie !== initialFormState.dataInterventie ||
        currentState.formData !== initialFormState.formData

      setFormModified(hasChanged)
    }, [dataEmiterii, dataInterventie, formData, initialFormState])

    // Reset form modified state after successful submission
    useEffect(() => {
      if (onSubmit && !isSubmitting) {
        // Update the initial state to match current state after successful save
        setInitialFormState({
          dataEmiterii,
          dataInterventie,
          formData: safeSerializeFormData(formData),
        })
        setFormModified(false)
      }
    }, [onSubmit, isSubmitting, dataEmiterii, dataInterventie, formData])

    // În componenta LucrareForm, adăugați:
    const { showPrompt, handleConfirm, handleCancel, handleCancel2 } = useNavigationPrompt(formModified)

    // Handle cancel with confirmation if form is modified
    const handleCancelWithConfirmation = () => {
      if (formModified && onCancel) {
        // Show confirmation dialog
        handleNavigation("#cancel")
      } else if (onCancel) {
        onCancel()
      }
    }

    // Confirm cancel action
    const confirmCancelAction = () => {
      if (onCancel) {
        onCancel()
      }
    }

    // Handle date selection with proper time preservation
    const handleDateEmiteriiSelect = useCallback(
      (date: Date | undefined) => {
        if (!date) {
          setDataEmiterii(undefined)
          return
        }

        // Create a new date to avoid mutation
        const newDate = new Date(date)

        // If we already have a date, preserve the time
        if (dataEmiterii) {
          newDate.setHours(dataEmiterii.getHours(), dataEmiterii.getMinutes(), dataEmiterii.getSeconds())
        }

        setDataEmiterii(newDate)
      },
      [dataEmiterii, setDataEmiterii],
    )

    const handleDateInterventieSelect = useCallback(
      (date: Date | undefined) => {
        if (!date) {
          setDataInterventie(undefined)
          return
        }

        // Create a new date to avoid mutation
        let newDate = new Date(date)

        // Enforce min date = today (no past dates)
        const todayStart = startOfDay(new Date())
        if (isBefore(startOfDay(newDate), todayStart)) {
          newDate = new Date(todayStart)
          try { toast({ title: "Dată invalidă", description: "Nu poți selecta o dată din trecut. Am setat data de azi.", variant: "destructive" }) } catch {}
        }

        // If we already have a date, preserve the time
        if (dataInterventie) {
          newDate.setHours(dataInterventie.getHours(), dataInterventie.getMinutes(), dataInterventie.getSeconds())
        }

        setDataInterventie(newDate)
      },
      [dataInterventie, setDataInterventie],
    )

    // Actualizăm funcția handleTimeEmiteriiChange pentru a folosi formatul de 24 de ore
    const handleTimeEmiteriiChange = useCallback(
      (newTime: string) => {
        setTimeEmiterii(newTime)

        if (dataEmiterii) {
          // Creăm o nouă dată cu ora actualizată
          const [hours, minutes] = newTime.split(":").map(Number)
          const newDate = new Date(dataEmiterii)
          newDate.setHours(hours, minutes)
          setDataEmiterii(newDate)
        }
      },
      [dataEmiterii, setDataEmiterii],
    )

    // Actualizăm funcția handleTimeInterventieChange pentru a folosi formatul de 24 de ore
    const handleTimeInterventieChange = useCallback(
      (newTime: string) => {
        setTimeInterventie(newTime)

        if (dataInterventie) {
          // Creăm o nouă dată cu ora actualizată
          const [hours, minutes] = newTime.split(":").map(Number)
          const newDate = new Date(dataInterventie)
          newDate.setHours(hours, minutes)
          setDataInterventie(newDate)
        }
      },
      [dataInterventie, setDataInterventie],
    )

    // Actualizăm efectul pentru a folosi formatul de 24 de ore
    useEffect(() => {
      if (dataEmiterii) {
        // Păstrăm ora curentă dacă data se schimbă
        const currentTime = timeEmiterii || formatTime24(new Date())
        setTimeEmiterii(currentTime)
      }
    }, [dataEmiterii, timeEmiterii])

    // Actualizăm efectul pentru a folosi formatul de 24 de ore
    useEffect(() => {
      if (dataInterventie) {
        // Păstrăm ora curentă dacă data se schimbă
        const currentTime = timeInterventie || formatTime24(new Date())
        setTimeInterventie(currentTime)
      }
    }, [dataInterventie, timeInterventie])

    // Adăugăm efect pentru calcularea garanției când se schimbă tipul de lucrare
    useEffect(() => {
      const currentGarantieExpira = (formData as any)?.garantieExpira ?? null
      const currentGarantieZile = (formData as any)?.garantieZileRamase ?? null

      // Calculăm garanția doar pentru "Intervenție în garanție" și când avem echipament selectat
      if (formData.tipLucrare === "Intervenție în garanție" && selectedEquipment) {
        const warranty = getWarrantyDisplayInfo(selectedEquipment)
        setWarrantyInfo(warranty)
        
        // Actualizăm informațiile de garanție în formData
        if (handleCustomChange) {
          if (warranty.warrantyExpires !== currentGarantieExpira) {
            handleCustomChange("garantieExpira", warranty.warrantyExpires)
          }
          if (warranty.daysRemaining !== currentGarantieZile) {
            handleCustomChange("garantieZileRamase", warranty.daysRemaining)
          }
        }
      } else if (formData.tipLucrare !== "Intervenție în garanție") {
        // Resetăm informațiile de garanție pentru alte tipuri de lucrări
        setWarrantyInfo(null)
        if (handleCustomChange) {
          if (currentGarantieExpira !== null) {
            handleCustomChange("garantieExpira", null)
          }
          if (currentGarantieZile !== null) {
            handleCustomChange("garantieZileRamase", null)
          }
        }
      }
    }, [formData.tipLucrare, selectedEquipment, handleCustomChange])

    // Obținem clienții din Firestore
    const {
      data: clienti,
      loading: loadingClienti,
      error: clientiError,
    } = useFirebaseCollection<Client>("clienti", [orderBy("nume", "asc")])

    // Actualizăm lista filtrată de clienți când se schimbă termenul de căutare sau lista de clienți
    useEffect(() => {
      if (clienti && clienti.length > 0) {
        if (clientSearchTerm.trim() === "") {
          setFilteredClients(clienti)
        } else {
          const searchTermLower = clientSearchTerm.toLowerCase()
          const normalized = (s?: string) => String(s || "").toLowerCase()
          const filtered = clienti.filter((client) => {
            // match pe nume client
            if (normalized(client.nume).includes(searchTermLower)) return true
            // match pe locații (nume/adresă)
            const locs = Array.isArray(client.locatii) ? client.locatii : []
            return locs.some((loc: any) => normalized(loc?.nume).includes(searchTermLower) || normalized(loc?.adresa).includes(searchTermLower))
          })
          setFilteredClients(filtered)
        }
      } else {
        setFilteredClients([])
      }
      // Resetăm indexul activ când se modifică lista sau termenul de căutare
      setClientActiveIndex(-1)
    }, [clientSearchTerm, clienti])

    // Scroll către elementul activ din listă pentru vizibilitate
    useEffect(() => {
      if (clientActiveIndex < 0) return
      const container = clientListRef.current
      if (!container) return
      const el = container.querySelector(`[data-index="${clientActiveIndex}"]`) as HTMLElement | null
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest' })
      }
    }, [clientActiveIndex])

    // Încărcăm tehnicienii direct din Firestore
    useEffect(() => {
      const fetchTehnicieni = async () => {
        try {
          setLoadingTehnicieni(true)
          const tehnicieniQuery = query(collection(db, "users"), where("role", "==", "tehnician"))

          const unsubscribe = onSnapshot(
            tehnicieniQuery,
            (snapshot) => {
              const tehnicieniData = snapshot.docs.map((doc) => ({
                id: doc.id,
                ...doc.data(),
              }))
              setTehnicieni(tehnicieniData)
              setLoadingTehnicieni(false)
            },
            (error) => {
              console.error("Eroare la încărcarea tehnicienilor:", error)
              setLoadingTehnicieni(false)
            },
          )

          return () => unsubscribe()
        } catch (error) {
          console.error("Eroare la încărcarea tehnicienilor:", error)
          setLoadingTehnicieni(false)
        }
      }

      fetchTehnicieni()
    }, [])

    useEffect(() => {
      const unsub = subscribeTechnicianGroups(setTechnicianGroups)
      return () => unsub()
    }, [])

    const techniciansGroupedForSelect = useMemo(() => {
      const sortedGroups = sortTechnicianGroups(technicianGroups)
      const sortedIds = sortedGroups.map((g) => g.id)
      const labelByKey = new Map<string, string>()
      sortedGroups.forEach((g) => labelByKey.set(g.id, g.name))
      const noneKey = "__none__"
      labelByKey.set(noneKey, "Fără grup")

      const bucket = new Map<string, any[]>()
      for (const t of tehnicieni) {
        const rawIds = (t as any)?.technicianGroupIds
        const ids = Array.isArray(rawIds) ? rawIds.map(String) : []
        const primary = primaryDisplayGroupId(sortedIds, ids) ?? noneKey
        const list = bucket.get(primary) || []
        list.push(t)
        bucket.set(primary, list)
      }
      for (const list of bucket.values()) {
        list.sort((a, b) =>
          String(a.displayName || "").localeCompare(String(b.displayName || ""), "ro", { sensitivity: "base" }),
        )
      }
      const sectionOrder: string[] = []
      for (const id of sortedIds) {
        if ((bucket.get(id)?.length ?? 0) > 0) sectionOrder.push(id)
      }
      if ((bucket.get(noneKey)?.length ?? 0) > 0) sectionOrder.push(noneKey)
      return { sectionOrder, labelByKey, bucket, noneKey }
    }, [tehnicieni, technicianGroups])

    // Modificăm funcția handleClientChange pentru a reseta echipamentul când se schimbă clientul
    const handleClientChange = async (value: string) => {
      if (associationLocked) return // Asocierea validă a reintervenției este păstrată
      // Găsim clientul selectat
      const client = clienti.find((c) => c.id === value)

      if (!client) {
        console.error("Clientul selectat nu a fost găsit în lista de clienți")
        toast({
          title: "Eroare",
          description: "Clientul selectat nu a fost găsit. Vă rugăm să încercați din nou.",
          variant: "destructive",
        })
        return
      }

      // Actualizăm formData cu noul client
      handleSelectChange("client", client.nume)

      // Resetăm câmpurile dependente doar dacă clientul s-a schimbă
      if (selectedClient?.id !== client.id) {
        handleSelectChange("locatie", "")
        handleSelectChange("echipament", "")
        handleSelectChange("persoanaContact", "")
        handleSelectChange("telefon", "")
        // Resetăm contractul selectat (pentru Intervenție în contract/Contractare)
        handleSelectChange("contract", "")
        handleSelectChange("contractNumber", "")
        handleSelectChange("contractType", "")

        // Resetăm echipamentul selectat
        if (handleCustomChange) {
          handleCustomChange("echipamentId", "")
          handleCustomChange("echipamentCod", "")
          handleCustomChange("equipmentIds", [])
          handleCustomChange("locationId", "")
          handleCustomChange("persoanaContactEmail", "")
          handleCustomChange("contactId", "")
        }

        // Resetăm echipamentele disponibile
        setAvailableEquipments([])
        setEquipmentsLoaded(false)

        // Resetăm acordeonul doar dacă clientul s-a schimbat
        setShowContactAccordion(false)
        setExistingWorkOnEquipment([])
        setRecentInterventionSuggestions([])
      }

      // Actualizăm starea pentru clientul selectat
      setSelectedClient(client)

      // Propagăm ID-ul stabil al clientului în payload-ul de lucrare (backward compatible)
      if (handleCustomChange && client?.id) {
        handleCustomChange("clientId", String(client.id))
      }

      console.log("Client selectat:", client)
    }

    // Modificăm funcția handleLocationChange pentru a încărca echipamentele disponibile pentru locația selectată
    const handleLocationChange = (value: string) => {
      if (associationLocked) return // Asocierea validă a reintervenției este păstrată
      if (!selectedClient) {
        console.error("Nu există un client selectat")
        return
      }

      let selectedLocation: Locatie | undefined
      try { selectedLocation = resolveTicketLocation(selectedClient, { ...formData, locatie: value }) as Locatie } catch { /* explicit selection required */ }

      // Actualizăm datele formularului
      handleSelectChange("locatie", value)

      // Resetăm echipamentul selectat doar dacă locația s-a schimbat
      if (selectedLocatie?.nume !== value) {
        handleSelectChange("echipament", "")

        // Resetăm echipamentul selectat
        if (handleCustomChange) {
          handleCustomChange("echipamentId", "")
          handleCustomChange("echipamentCod", "")
          handleCustomChange("equipmentIds", [])
          handleCustomChange("persoanaContactEmail", "")
          handleCustomChange("contactId", "")
        }
        
        // Resetăm și lista de lucrări existente
        setExistingWorkOnEquipment([])
        setRecentInterventionSuggestions([])
        setSelectedEquipment(null)
        setWarrantyInfo(null)
      }

      // Actualizăm echipamentele disponibile
      if (selectedLocation && selectedLocation.echipamente) {
        console.log("Setăm echipamentele disponibile:", selectedLocation.echipamente)
        setAvailableEquipments([...(selectedLocation.echipamente || [])].sort((a, b) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))
        setEquipmentsLoaded(true)
      } else {
        console.log("Nu există echipamente pentru locația selectată")
        // Fallback: dacă edităm o Revizie și avem equipmentIds pe lucrare, încercăm să le găsim în client
        const ids = Array.isArray((formData as any).equipmentIds) ? ((formData as any).equipmentIds as string[]) : []
        if (ids.length && selectedClient) {
          const allEquipments = (selectedClient.locatii || []).flatMap((l: any) => l?.echipamente || [])
          const matched = allEquipments.filter((e: any) => ids.includes(String(e.id)) || ids.includes(String(e.cod)))
          if (matched.length) {
            console.log("Fallback: echipamente potrivite găsite în alte locații ale clientului:", matched)
            setAvailableEquipments([...matched].sort((a, b) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))
            setEquipmentsLoaded(true)
          } else {
            // Ultim fallback: construim placeholdere din ids ca să permitem selecția și salvarea
            const placeholders = ids.map((id) => ({ id, nume: id } as any))
            console.log("Fallback: nu s-au găsit echipamente în client; folosim placeholdere din equipmentIds:", placeholders)
            setAvailableEquipments(placeholders)
            setEquipmentsLoaded(true)
          }
        } else {
          // Nu goli lista dacă avem deja selecții pentru revizie; păstrăm/afișăm placeholdere
          const ids = Array.isArray((formData as any).equipmentIds) ? ((formData as any).equipmentIds as string[]) : []
          if (ids.length) {
            const placeholders = ids.map((id) => ({ id, nume: id } as any))
            setAvailableEquipments(placeholders)
            setEquipmentsLoaded(true)
          } else {
        setAvailableEquipments([])
        setEquipmentsLoaded(true)
          }
        }
      }

      // Actualizăm locația selectată
      setSelectedLocatie(selectedLocation || null)

      // Propagăm ID-ul stabil al locației în payload-ul de lucrare (backward compatible)
      if (handleCustomChange) {
        const locId = (selectedLocation as any)?.id
        handleCustomChange("locationId", locId ? String(locId) : "")
      }
    }

    // Funcție pentru verificarea lucrărilor existente pe echipament
    const checkExistingWorkOrders = async (equipmentId: string, equipmentCod: string, equipmentName?: string) => {
      if (isEdit) return [] as ActiveWorkSummary[] // Nu verificăm la editare, doar la creare
      
      setCheckingEquipment(true)
      try {
        // Statusi care indică o lucrare activă
        const activeStatuses = [
          "Listată",
          "Atribuită", 
          "În lucru",
          "În așteptare",
          "Amânată",
          "Programată"
        ]

        const isActiveStatus = (status: unknown) => {
          const normalized = String(status || "").toLowerCase()
          return activeStatuses.some((activeStatus) => normalized.includes(activeStatus.toLowerCase()))
        }

        const toSummary = (id: string, raw: any): ActiveWorkSummary => ({
          id,
          nrDisplay: String(raw?.nrLucrare || raw?.numarRaport || id),
          statusLucrare: String(raw?.statusLucrare || "N/A"),
          dataInterventie: raw?.dataInterventie ? String(raw.dataInterventie) : undefined,
          tehnicieni: Array.isArray(raw?.tehnicieni) ? raw.tehnicieni.map((t: unknown) => String(t)) : [],
        })

        const byId = new Map<string, ActiveWorkSummary>()
        const addSnapshotToMap = (snapshot: any) => {
          snapshot.docs.forEach((docSnap: any) => {
            const raw = docSnap.data()
            if (!isActiveStatus(raw?.statusLucrare)) return
            const docId = String(docSnap.id || "")
            if (!docId) return
            byId.set(docId, toSummary(docId, raw))
          })
        }

        if (equipmentId) {
          const lucrariQuery = query(
            collection(db, "lucrari"),
            where("echipamentId", "==", equipmentId)
          )
          const snapshot = await getDocs(lucrariQuery)
          addSnapshotToMap(snapshot)
        }

        if (equipmentCod && (byId.size === 0 || !equipmentId)) {
          const lucrariByCodQuery = query(
            collection(db, "lucrari"),
            where("echipamentCod", "==", equipmentCod)
          )
          const codSnapshot = await getDocs(lucrariByCodQuery)
          addSnapshotToMap(codSnapshot)
        }

        if (equipmentName && byId.size === 0 && !equipmentId && !equipmentCod) {
          const lucrariByNameQuery = query(
            collection(db, "lucrari"),
            where("echipament", "==", equipmentName)
          )
          const nameSnapshot = await getDocs(lucrariByNameQuery)
          addSnapshotToMap(nameSnapshot)
        }

        const existingWorks = Array.from(byId.values())
        setExistingWorkOnEquipment(existingWorks)
        return existingWorks
      } catch (error) {
        console.error("Eroare la verificarea tichetelor existente:", error)
        return [] as ActiveWorkSummary[]
      } finally {
        setCheckingEquipment(false)
      }
    }

    const checkRecentCompletedInterventions = async (equipment: Echipament) => {
      if (isEdit || isMultiEquipment) {
        setRecentInterventionSourceWorks([])
        setRecentInterventionSuggestions([])
        return [] as RecentInterventionSuggestion[]
      }

      setCheckingRecentInterventions(true)
      try {
        const lookupKeys = getEquipmentLookupKeys({
          id: equipment?.id,
          cod: equipment?.cod,
          nume: equipment?.nume,
        })

        let docs: any[] = []
        for (const lookup of lookupKeys) {
          const snap = await getDocs(query(collection(db, "lucrari"), where(lookup.field, "==", lookup.value)))
          docs = snap.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))
          if (docs.length > 0) break
        }

        setRecentInterventionSourceWorks(docs)
        const suggestions = filterRecentCompletedInterventions(docs, {
          excludeWorkId: currentWorkOrderId,
          currentDefectText: formData.defectReclamat,
          similarScoreThreshold: SIMILAR_CAUSE_SCORE_THRESHOLD,
          currentClientId: String(selectedClient?.id || formData.clientId || "").trim(),
          currentClientName: formData.client,
          currentLocationId: String(formData.locationId || "").trim(),
          currentLocationName: formData.locatie,
        })
        setRecentInterventionSuggestions(suggestions)
        return suggestions
      } catch (error) {
        console.error("Eroare la verificarea intervențiilor recente:", error)
        setRecentInterventionSourceWorks([])
        setRecentInterventionSuggestions([])
        return [] as RecentInterventionSuggestion[]
      } finally {
        setCheckingRecentInterventions(false)
      }
    }

    useEffect(() => {
      if (isEdit || isMultiEquipment) {
        if (recentInterventionSuggestions.length > 0) {
          setRecentInterventionSuggestions([])
        }
        if (recentInterventionSourceWorks.length > 0) {
          setRecentInterventionSourceWorks([])
        }
        return
      }
      if (recentInterventionSourceWorks.length === 0) {
        if (recentInterventionSuggestions.length > 0) {
          setRecentInterventionSuggestions([])
        }
        return
      }
      const rescored = filterRecentCompletedInterventions(recentInterventionSourceWorks, {
        excludeWorkId: currentWorkOrderId,
        currentDefectText: formData.defectReclamat,
        similarScoreThreshold: SIMILAR_CAUSE_SCORE_THRESHOLD,
        currentClientId: String(selectedClient?.id || formData.clientId || "").trim(),
        currentClientName: formData.client,
        currentLocationId: String(formData.locationId || "").trim(),
        currentLocationName: formData.locatie,
      })
      setRecentInterventionSuggestions(rescored)
    }, [
      currentWorkOrderId,
      formData.client,
      formData.clientId,
      formData.defectReclamat,
      formData.locatie,
      formData.locationId,
      formData.tipLucrare,
      isEdit,
      recentInterventionSourceWorks,
      selectedClient?.id,
    ])

    // Adăugăm funcție pentru selectarea echipamentului
    // Înlocuim funcția handleEquipmentSelect existentă cu această versiune actualizată:
    const revisionEquipmentState = isReintervention && Array.isArray(formData.reinterventionEquipmentIds)
      ? revisionReinterventionEquipment(selectedClient || {}, formData) : null
    const equipmentLocked = revisionEquipmentState
      ? Boolean(revisionEquipmentState.message) || (revisionEquipmentState.ids.length === 1 && revisionEquipmentState.equipments.some(e => e.id === formData.echipamentId))
      : associationLocked
    const selectableEquipments = revisionEquipmentState ? revisionEquipmentState.equipments as Echipament[] : availableEquipments

    const handleEquipmentSelect = async (equipmentId: string, equipment: Echipament) => {
      if (equipmentLocked || !selectableEquipments.some(e => e.id === equipmentId)) return
      console.log("Echipament selectat în TichetForm:", equipment)

      // Actualizăm toate câmpurile relevante (ordine: ID -> cod -> nume)
      if (handleCustomChange) {
        handleCustomChange("echipamentId", equipmentId)
        handleCustomChange("echipamentCod", equipment.cod)
        // Adăugăm și modelul echipamentului dacă există
        if (equipment.model) {
          handleCustomChange("echipamentModel", equipment.model)
        }
      }
      handleSelectChange("echipament", equipment.nume)

      // Setăm echipamentul selectat și calculăm garanția
      setSelectedEquipment(equipment)
      
      // Verificăm dacă există lucrări active pe acest echipament
      await checkExistingWorkOrders(equipmentId, equipment.cod)
      await checkRecentCompletedInterventions(equipment)
      
      // Calculăm informațiile de garanție pentru echipamentul selectat
      if (formData.tipLucrare === "Intervenție în garanție") {
        const warranty = getWarrantyDisplayInfo(equipment)
        setWarrantyInfo(warranty)
        
        // Actualizăm informațiile de garanție în formData dacă există handleCustomChange
        if (handleCustomChange) {
          handleCustomChange("garantieExpira", warranty.warrantyExpires)
          handleCustomChange("garantieZileRamase", warranty.daysRemaining)
        }
      }

      // Afișăm un toast pentru feedback
      toast({
        title: "Echipament selectat",
        description: `Ați selectat echipamentul ${equipment.nume} (cod: ${equipment.cod})`,
        variant: "default",
      })
    }

    // Actualizăm clientul selectat și locațiile când se schimbă clientul
    useEffect(() => {
      if (formData && formData.client && clienti && clienti.length > 0) {
        const wantedClientId = String((formData as any)?.clientId || "").trim()
        const byName = clienti.filter(c => c.nume === formData.client)
        const client = wantedClientId ? clienti.find(c => c.id === wantedClientId) : byName.length === 1 ? byName[0] : undefined
        if (client) {
          setSelectedClient(client)

          // Actualizăm locațiile
          if (client.locatii && client.locatii.length > 0) {
            setLocatii([...client.locatii].sort((a, b) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))
          } else {
            // Dacă clientul nu are locații, creăm una implicită cu persoanele de contact existente
            const defaultLocatie: Locatie = {
              nume: "Sediu principal",
              adresa: client.adresa || "",
              persoaneContact:
                client.persoaneContact && client.persoaneContact.length > 0
                  ? client.persoaneContact
                  : [{ nume: (client as any).persoanaContact || "", telefon: (client as any).telefon || "", email: "", functie: "" }],
              echipamente: [],
            }
            setLocatii([defaultLocatie])
          }

          let linkedLocation: Locatie | null = null
          try { linkedLocation = resolveTicketLocation(client, formData) as Locatie } catch { /* selection required */ }
          if (selectedLocatie !== linkedLocation) {
            setSelectedLocatie(linkedLocation)
            setPersoaneContact(linkedLocation?.persoaneContact || [])
            setShowContactAccordion(Boolean(linkedLocation))
            setAvailableEquipments(linkedLocation?.echipamente || [])
            setEquipmentsLoaded(Boolean(linkedLocation))
          }

          // Backfill la editare/reintervenție: dacă avem doar locationId, completăm numele locației în formular.
          if (!formData.locatie) {
            const wantedLocationId = String((formData as any)?.locationId || "").trim()
            if (wantedLocationId) {
              const byLocationId = (client.locatii || []).find(
                (loc: any) => String((loc as any)?.id || "").trim() === wantedLocationId,
              )
              if (byLocationId?.nume) {
                handleSelectChange("locatie", String(byLocationId.nume))
              }
            }
          }
        }
      }
    }, [formData, formData?.client, clienti, selectedLocatie])

    // Adăugăm un efect special pentru a gestiona încărcarea inițială a locației și echipamentelor
    useEffect(() => {
      // Verificăm dacă avem date inițiale și client selectat
      if (initialData && selectedClient) {
        // Dacă locația din formData nu e setată, încercăm să o completăm din datele inițiale
        if (!formData.locatie && (initialData as any)?.locatie) {
          console.log("Completăm locația lipsă din initialData.locatie:", (initialData as any).locatie)
          handleSelectChange("locatie", (initialData as any).locatie)
        }
      }
      if (initialData && selectedClient && (formData.locatie || (initialData as any)?.locatie)) {
        console.log("Încărcare inițială a locației și echipamentelor", {
          initialData,
          selectedClient,
          formDataLocatie: formData.locatie || (initialData as any)?.locatie,
          formDataEchipamentId: formData.echipamentId,
          formDataEchipament: formData.echipament,
        })

        // Găsim locația selectată în client
        let locatie: Locatie | undefined
        try { locatie = resolveTicketLocation(selectedClient, formData) as Locatie } catch { /* explicit selection required */ }

        if (locatie) {
          console.log("Locație găsită în client:", locatie)
          if (!formData.locatie && (locatie as any)?.nume) {
            handleSelectChange("locatie", String((locatie as any).nume))
          }
          setSelectedLocatie(locatie)

          // Setăm persoanele de contact
          if (locatie.persoaneContact) {
            setPersoaneContact([...(locatie.persoaneContact || [])].sort((a, b) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))

            // Actualizăm persoanele de contact în formData dacă nu există deja
            if (!protectContactDraft && handleCustomChange && (!formData.persoaneContact || formData.persoaneContact.length === 0)) {
              handleCustomChange("persoaneContact", locatie.persoaneContact)
            }
          }

          // Activăm afișarea acordeonului
          setShowContactAccordion(true)

          // Încărcăm echipamentele pentru locația selectată
          if (locatie.echipamente && locatie.echipamente.length > 0) {
            console.log("Echipamente găsite pentru locație:", locatie.echipamente)
            setAvailableEquipments([...(locatie.echipamente || [])].sort((a, b) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))
            setEquipmentsLoaded(true)

            // Verificăm dacă există un echipament selectat în datele inițiale
            if (formData.echipamentId) {
              console.log("Căutăm echipamentul cu ID:", formData.echipamentId)
              const selectedEquipment = locatie.echipamente.find((e) => e.id === formData.echipamentId)

              if (selectedEquipment) {
                console.log("Echipament găsit în locație după ID:", selectedEquipment)
              } else {
                console.log("Echipamentul cu ID", formData.echipamentId, "nu a fost găsit în locația", formData.locatie)

                // Dacă nu am găsit echipamentul după ID, dar avem numele echipamentului, încercăm să-l găsim după nume
                if (formData.echipament && !triedFindByName) {
                  console.log("Încercăm să găsim echipamentul după nume:", formData.echipament)
                  const equipmentByName = locatie.echipamente.find((e) => e.nume === formData.echipament)

                  if (equipmentByName) {
                    console.log("Echipament găsit în locație după nume:", equipmentByName)

                    // Actualizăm ID-ul echipamentului în formData
                    if (handleCustomChange) {
                      handleCustomChange("echipamentId", equipmentByName.id)
                      handleCustomChange("echipamentCod", equipmentByName.cod)
                    }

                    setTriedFindByName(true)
                  } else {
                    console.log(
                      "Echipamentul cu numele",
                      formData.echipament,
                      "nu a fost găsit în locația",
                      formData.locatie,
                    )
                  }
                }
              }
            } else if (formData.echipament && !triedFindByName) {
              // Dacă nu avem ID, dar avem numele echipamentului, încercăm să-l găsim după nume
              console.log("Nu avem ID, încercăm să găsim echipamentul după nume:", formData.echipament)
              const equipmentByName = locatie.echipamente.find((e) => e.nume === formData.echipament)

              if (equipmentByName) {
                console.log("Echipament găsit în locație după nume:", equipmentByName)

                // Actualizăm ID-ul echipamentului în formData
                if (handleCustomChange) {
                  handleCustomChange("echipamentId", equipmentByName.id)
                  handleCustomChange("echipamentCod", equipmentByName.cod)
                }

                setTriedFindByName(true)
              } else {
                console.log(
                  "Echipamentul cu numele",
                  formData.echipament,
                  "nu a fost găsit în locația",
                  formData.locatie,
                )
              }
            }
          } else {
            console.log("Nu există echipamente pentru locația", formData.locatie)
            // Fallback: încearcă să populezi din equipmentIds ale lucrării (revizie)
            const ids = Array.isArray((formData as any).equipmentIds) ? ((formData as any).equipmentIds as string[]) : []
            if (ids.length) {
              if (selectedClient) {
                const allEquipments = (selectedClient.locatii || []).flatMap((l: any) => l?.echipamente || [])
                const matched = allEquipments.filter((e: any) => ids.includes(String(e.id)) || ids.includes(String(e.cod)))
                if (matched.length) {
                  setAvailableEquipments([...matched].sort((a, b) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))
                  setEquipmentsLoaded(true)
                } else {
                  const placeholders = ids.map((id) => ({ id, nume: id } as any))
                  setAvailableEquipments(placeholders)
                  setEquipmentsLoaded(true)
                }
              } else {
                // Clientul nu e încă încărcat: afișăm placeholdere ca să nu rămână lista goală
                const placeholders = ids.map((id) => ({ id, nume: id } as any))
                setAvailableEquipments(placeholders)
                setEquipmentsLoaded(true)
              }
            } else {
            setAvailableEquipments([])
            setEquipmentsLoaded(true)
            }
          }
        } else {
          console.log("Locația", formData.locatie, "nu a fost găsită în clientul", selectedClient.nume)
        }
      }
    }, [
      initialData,
      selectedClient,
      formData.locatie,
      formData.echipamentId,
      formData.echipament,
      handleCustomChange,
      triedFindByName,
      protectContactDraft,
    ])

    // IMPORTANT (safety): nu mai mapăm automat echipamentul după nume -> ID.
    // Pentru lucrări vechi care au doar `echipament` (text) folosim `fallbackName` doar ca afișare,
    // iar utilizatorul trebuie să re-selecteze explicit un echipament pentru a obține `echipamentId`.
    useEffect(() => {
      if (formData.echipament && !formData.echipamentId && availableEquipments.length > 0 && !triedFindByName) {
        setTriedFindByName(true)
      }
    }, [formData.echipament, formData.echipamentId, availableEquipments.length, triedFindByName])

    // Adăugăm un nou efect pentru a forța selecția echipamentului după nume
    // Adăugăm acest efect după efectul care încarcă echipamentele:

    // IMPORTANT (safety): nu mai forțăm selecția după nume în edit.

    // IMPORTANT (safety): nu mai facem selecție automată în dropdown.
    // Dropdown-ul se bazează strict pe `formData.echipamentId` (dacă există).
    useEffect(() => {
      if (isEdit && !triedSelectEquipment && equipmentsLoaded) {
        setTriedSelectEquipment(true)
      }
    }, [isEdit, triedSelectEquipment, equipmentsLoaded])

    // Adăugăm funcție pentru gestionarea selecției locației
    const handleLocatieSelect = (locationId: string) => {
      if (associationLocked) return
      const matches = locatii.filter(loc => String(loc.id || loc.nume) === locationId)
      const locatie = matches.length === 1 ? matches[0] : undefined
      if (locatie) {
        console.log("Locație găsită:", locatie)
        setSelectedLocatie(locatie)

        // Actualizăm persoanele de contact disponibile pentru această locație
        if (locatie.persoaneContact && locatie.persoaneContact.length > 0) {
          console.log("Persoane de contact găsite:", locatie.persoaneContact)
          setPersoaneContact([...(locatie.persoaneContact || [])].sort((a, b) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))

          // Automatically associate all contacts with the work entry
          if (handleCustomChange) {
            handleCustomChange("persoaneContact", locatie.persoaneContact)
          }

          // The operator selects the primary contact explicitly, including duplicate names.
          handleSelectChange("persoanaContact", "")
          handleSelectChange("telefon", "")
          handleCustomChange?.("persoanaContactEmail", "")
          handleCustomChange?.("contactId", "")

        } else {
          console.log("Nu există persoane de contact pentru această locație")
          setPersoaneContact([])

          // Clear the contacts array
          if (handleCustomChange) {
            handleCustomChange("persoaneContact", [])
          }

          // Clear the primary contact fields
          handleSelectChange("persoanaContact", "")
          handleSelectChange("telefon", "")
          if (handleCustomChange) {
            handleCustomChange("persoanaContactEmail", "")
            handleCustomChange("contactId", "")
          }
        }

        // Actualizăm echipamentele disponibile pentru această locație
        if (locatie.echipamente && locatie.echipamente.length > 0) {
          console.log("Echipamente găsite pentru locație:", locatie.echipamente)
          setAvailableEquipments([...(locatie.echipamente || [])].sort((a, b) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))
          setEquipmentsLoaded(true)

          // Resetăm flag-ul pentru a permite o nouă încercare de selecție a echipamentului
          setTriedSelectEquipment(false)
        } else {
          console.log("Nu există echipamente pentru această locație")
          const ids = Array.isArray((formData as any).equipmentIds) ? ((formData as any).equipmentIds as string[]) : []
          if (ids.length) {
            const placeholders = ids.map((id) => ({ id, nume: id } as any))
            setAvailableEquipments(placeholders)
            setEquipmentsLoaded(true)
          } else {
          setAvailableEquipments([])
          setEquipmentsLoaded(true)
          }
        }

        // Activăm afișarea acordeonului și nu-l dezactivăm
        setShowContactAccordion(true)

        // Actualizăm câmpul locație în formData
        handleSelectChange("locatie", locatie.nume)

        // Propagăm ID-ul stabil al locației + resetăm selecții dependente (backward compatible)
        if (handleCustomChange) {
          const locId = (locatie as any)?.id
          handleCustomChange("locationId", locId ? String(locId) : "")
          handleCustomChange("equipmentIds", [])
          if (formData.contactSelectionRequired) handleCustomChange("contactSelectionMessage", "")
        }
      }
    }

    const handleContactSelect = (contactId: string) => {
      if (!selectedClient || !handleCustomChange) return
      try {
        const selected = freshReinterventionContact(selectedClient, { ...formData, contactId })
        if (isEdit) {
          // Selecting a primary contact does not discard unrelated ticket overrides or custom contacts.
          const fields = ["persoanaContact", "telefon", "persoanaContactEmail"]
          for (const field of [...fields, "contactId"]) handleCustomChange(field, selected[field])
          handleCustomChange("contactSync", { ...selected.contactSync,
            values: { ...formData.contactSync?.values, ...Object.fromEntries(fields.map(field => [field, selected[field]])) },
            conflicts: (formData.contactSync?.conflicts || []).filter(field => !fields.includes(field)) })
        } else {
          for (const [field, value] of Object.entries(selected)) handleCustomChange(field, value)
          if (formData.contactSelectionRequired) handleCustomChange("contactSelectionMessage", "")
        }
      } catch (error) {
        toast({ title: "Selectarea contactului", description: error instanceof Error ? error.message : "Contact indisponibil", variant: "destructive" })
      }
    }

    // Adăugăm o funcție pentru a forța încărcarea echipamentelor pentru o locație
    // Adăugați această funcție după handleLocatieSelect (în jurul liniei 350):

    // Funcție pentru a forța încărcarea echipamentelor pentru o locație
    // IMPORTANT (safety): această funcție NU trebuie să modifice selecția de echipament (echipamentId).
    // În trecut făcea auto-mapare după nume și putea suprascrie selecția când existau nume duplicate.
    const forceLoadEquipments = useCallback((locatieNume: string) => {
        if (!selectedClient) return

        let locatie: Locatie | undefined
        try { locatie = resolveTicketLocation(selectedClient, { ...formData, locatie: locatieNume }) as Locatie } catch { /* no first-location fallback */ }
        if (locatie) {
          console.log("Forțăm încărcarea echipamentelor pentru locația:", locatieNume)

          if (locatie.echipamente && locatie.echipamente.length > 0) {
            console.log("Echipamente găsite pentru locație:", locatie.echipamente)
            setAvailableEquipments([...(locatie.echipamente || [])].sort((a, b) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))
            setEquipmentsLoaded(true)

            // Resetăm flag-ul pentru a permite o nouă încercare de selecție a echipamentului
            setTriedSelectEquipment(false)
          } else {
            console.log("Nu există echipamente pentru locația", locatieNume)
            const ids = Array.isArray((formData as any).equipmentIds) ? ((formData as any).equipmentIds as string[]) : []
            if (ids.length) {
              const placeholders = ids.map((id) => ({ id, nume: id } as any))
              setAvailableEquipments(placeholders)
              setEquipmentsLoaded(true)
            } else {
            setAvailableEquipments([])
            setEquipmentsLoaded(true)
            }
          }
        }
      }, [selectedClient, formData])

    // Adăugăm un efect pentru a forța încărcarea echipamentelor când se schimbă locația
    // Adăugați acest efect după efectul care actualizează clientul selectat:

    // Efect pentru a forța încărcarea echipamentelor când se schimbă locația
    useEffect(() => {
      if (formData.locatie && selectedClient) {
        console.log("Locația s-a schimbat, forțăm încărcarea echipamentelor:", formData.locatie)
        forceLoadEquipments(formData.locatie)
      }
    }, [formData.locatie, selectedClient, forceLoadEquipments])

    // Adăugăm un efect pentru a actualiza echipamentele când se schimbă locația selectată
    // fără a reseta selecția existentă
    useEffect(() => {
      if (selectedLocatie && selectedLocatie.echipamente) {
        console.log("Actualizare echipamente pentru locația selectată:", selectedLocatie.echipamente)
        setAvailableEquipments([...(selectedLocatie.echipamente || [])].sort((a, b) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))
        setEquipmentsLoaded(true)

        // Resetăm flag-ul pentru a permite o nouă încercare de selecție a echipamentului
        setTriedSelectEquipment(false)

        // Verificăm dacă echipamentul selectat există în noua listă
        if (formData.echipamentId) {
          const echipamentExista = selectedLocatie.echipamente?.some((e) => e.id === formData.echipamentId)
          if (!echipamentExista) {
            console.log("Echipamentul selectat anterior nu există în noua locație")
            // Opțional: putem reseta selecția aici dacă dorim
            // handleSelectChange("echipament", "");
            // if (handleCustomChange) {
            //   handleCustomChange("echipamentId", "");
            //   handleCustomChange("echipamentCod", "");
            // }
          }
        }
      }
    }, [selectedLocatie, formData.echipamentId])

    // Adăugăm un efect pentru a menține starea echipamentului selectat
    useEffect(() => {
      if (formData.echipamentId && availableEquipments.length > 0) {
        const selectedEquipment = availableEquipments.find((e) => e.id === formData.echipamentId)
        if (selectedEquipment) {
          console.log("Echipament găsit și setat în formular:", selectedEquipment)
          // Nu este nevoie să actualizăm formData aici, doar ne asigurăm că echipamentul este găsit
        } else {
          console.log("Echipamentul cu ID-ul", formData.echipamentId, "nu a fost găsit în lista disponibilă")
        }
      }
    }, [formData.echipamentId, availableEquipments])

    // Adaugă acest efect pentru debugging
    useEffect(() => {
      console.log("Stare availableEquipments:", availableEquipments)
      console.log("Stare formData.locatie:", formData.locatie)
      console.log("Stare formData.echipamentId:", formData.echipamentId)
      console.log("Stare formData.echipament:", formData.echipament)
      console.log("Condiție disabled:", !formData.locatie)
    }, [availableEquipments, formData.locatie, formData.echipamentId, formData.echipament])

    // Modificăm funcția handleClientAdded pentru a gestiona corect adăugarea clientului
    const handleClientAdded = (clientName?: string) => {
      if (clientName) {
      handleSelectChange("client", clientName)
      }
      setIsAddClientDialogOpen(false)
    }

    // O singură fereastră de client odată: cea nouă îi ia locul celei deschise.
    const openClientWindow = (kind: "add" | "edit" | "equipment") => {
      if (!mayLeaveWindows()) return
      setEditedClient(kind === "add" ? null : selectedClient)
      setIsAddClientDialogOpen(kind === "add")
      setIsEditClientDialogOpen(kind === "edit")
      setIsEditEquipmentDialogOpen(kind === "equipment")
    }

    // Funcție pentru a deschide editarea clientului selectat pentru adăugarea de locații
    const handleAddLocationToClient = () => {
      if (!selectedClient) {
        toast({
          title: "Eroare",
          description: "Nu există un client selectat",
          variant: "destructive",
        })
        return
      }
      openClientWindow("edit")
    }

    // Funcție pentru a gestiona editarea cu succes a clientului
    const handleClientEdited = async () => {
      // Reîncărcăm lista de clienți pentru a reflecta modificările
      console.log("Client editat, reîncărcând datele...")
      
      // Închide dialogul
      setIsEditClientDialogOpen(false)
      
      // Opțional: afișăm un mesaj de succes
      toast({
        title: "Client actualizat",
        description: "Locația nouă a fost adăugată cu succes la client.",
      })
    }

    // Funcții pentru editarea echipamentului din cardul de garanție
    const handleOpenEditEquipmentDialog = () => {
      if (!selectedClient || !selectedLocatie || !selectedEquipment) {
        toast({
          title: "Eroare",
          description: "Nu se poate edita echipamentul. Informații lipsă.",
          variant: "destructive",
        })
        return
      }

      // Găsim indexul locației în lista de locații a clientului
      let locationIndex = -1
      try {
        const location = resolveTicketLocation(selectedClient, { ...formData, locationId: selectedLocatie.id, locatie: selectedLocatie.nume })
        locationIndex = selectedClient.locatii?.indexOf(location as Locatie) ?? -1
      } catch { /* ambiguous or deleted location */ }
      if (locationIndex === -1) {
        toast({
          title: "Eroare", 
          description: "Nu s-a putut găsi locația în structura clientului.",
          variant: "destructive",
        })
        return
      }

      // Găsim indexul echipamentului în lista de echipamente a locației
      const equipmentIndex = selectedLocatie.echipamente.findIndex(eq => eq.id === selectedEquipment.id || eq.cod === selectedEquipment.cod) ?? -1
      if (equipmentIndex === -1) {
        toast({
          title: "Eroare",
          description: "Nu s-a putut găsi echipamentul în structura locației.",
          variant: "destructive", 
        })
        return
      }

      // Setăm datele pentru editare
      setEquipmentToEdit({
        equipment: selectedEquipment,
        locationIndex,
        equipmentIndex
      })

      // Deschidem dialogul de editare
      openClientWindow("equipment")
    }

    const handleEquipmentEdited = async () => {
      console.log("Echipament editat, reîncărcând datele...")
      
      try {
        // Reîncărcăm clientul pentru a obține datele actualizate
        if (selectedClient?.id) {
          const updatedClient = await getClientById(selectedClient.id)
          if (updatedClient) {
            setSelectedClient(updatedClient)
            
            // Actualizăm locațiile
            if (updatedClient.locatii && updatedClient.locatii.length > 0) {
              setLocatii([...updatedClient.locatii].sort((a: any, b: any) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))
              
                             // Găsim locația actualizată
               let updatedLocation: Locatie | undefined
               try { updatedLocation = resolveTicketLocation(updatedClient, formData) as Locatie } catch { /* association no longer valid */ }
              if (updatedLocation) {
                setSelectedLocatie(updatedLocation)
                setAvailableEquipments([...(updatedLocation.echipamente || [])].sort((a: any, b: any) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))
                
                                 // Găsim echipamentul actualizat
                 const updatedEquipment = updatedLocation.echipamente.find((eq: Echipament) => 
                   eq.id === selectedEquipment?.id || eq.cod === selectedEquipment?.cod
                 )
                if (updatedEquipment) {
                  setSelectedEquipment(updatedEquipment)
                  
                  // Recalculăm garanția cu datele actualizate
                  if (formData.tipLucrare === "Intervenție în garanție") {
                    const warranty = getWarrantyDisplayInfo(updatedEquipment)
                    setWarrantyInfo(warranty)
                    
                    if (handleCustomChange) {
                      handleCustomChange("garantieExpira", warranty.warrantyExpires)
                      handleCustomChange("garantieZileRamase", warranty.daysRemaining)
                    }
                  }
                }
              }
            }
          }
        }
        
        // Închide dialogul
        setIsEditEquipmentDialogOpen(false)
        setEquipmentToEdit(null)
        
        // Afișăm mesaj de succes
        toast({
          title: "Echipament actualizat",
          description: "Informațiile echipamentului au fost actualizate cu succes. Garanția a fost recalculată.",
        })
        
      } catch (error) {
        console.error("Eroare la reîncărcarea datelor după editarea echipamentului:", error)
        toast({
          title: "Avertisment",
          description: "Echipamentul a fost salvat, dar datele ar putea să nu se reflecte imediat. Reîncărcați pagina dacă este necesar.",
          variant: "destructive",
        })
      }
    }

    // Verificăm dacă un câmp are eroare
    const hasError = (fieldName: string) => fieldErrors.includes(fieldName)

    // Stilul pentru câmpurile cu eroare
    const errorStyle = "border-red-500 focus-visible:ring-red-500"

    const validateForm = () => {
      let isValid = true
      const errors: string[] = []

      if (!dataEmiterii) {
        errors.push("dataEmiterii")
        isValid = false
      }

      if (!dataInterventie) {
        errors.push("dataInterventie")
        isValid = false
      }

      if (!formData.tipLucrare) {
        errors.push("tipLucrare")
        isValid = false
      }

      if (
        (formData.tipLucrare === "Intervenție în contract" || formData.tipLucrare === "Contractare") &&
        !formData.contract
      ) {
        errors.push("contract")
        isValid = false
      }

      // Setăm erorile pentru a fi afișate vizual
      if (setFieldErrors) {
        setFieldErrors(errors)
      }

      return isValid
    }

    // Add a submit handler if onSubmit is provided
    const handleSubmit = async () => {
      if (!onSubmit) return

      if (!validateForm()) {
        setError("Vă rugăm să completați toate câmpurile obligatorii")
        return
      }

      const equipmentValidation = validateWorkEquipmentForCreation({
        tipLucrare: formData.tipLucrare,
        echipamentId: formData.echipamentId,
        echipamentCod: formData.echipamentCod,
        echipament: formData.echipament,
        equipmentIds: (formData as any).equipmentIds,
      })
      if (!equipmentValidation.valid) {
        setError(equipmentValidation.message)
        if (setFieldErrors) {
          const next = Array.from(new Set([...(fieldErrors || []), equipmentValidation.field]))
          setFieldErrors(next)
        }
        toast({
          title: equipmentValidation.field === "equipmentIds" ? "Selectați echipamentele" : "Echipament obligatoriu",
          description: equipmentValidation.message,
          variant: "destructive",
        })
        return
      }

      if (formData.tipLucrare === "Revizie") {
        const blocked = ((formData as any).equipmentIds || [])
          .filter((id: string) => isRecentRevisionBlocked(String(id || "").trim()))
          .map((id: string) => recentRevisionHits[id])
          .filter(Boolean) as RecentRevisionHit[]
        if (blocked.length > 0) {
          setError(`Există echipamente cu revizie efectuată în ultimele ${RECENT_REVISION_BLOCK_DAYS} zile.`)
          if (setFieldErrors) {
            const next = Array.from(new Set([...(fieldErrors || []), "equipmentIds"]))
            setFieldErrors(next)
          }
          toast({
            title: "Revizie blocată",
            description: `Nu puteți emite revizia pentru echipamente revizuite recent: ${blocked
              .map((hit) => `${hit.nrDisplay} (${hit.dateLabel})`)
              .join(", ")}.`,
            variant: "destructive",
          })
          return
        }
      }

      // Guard (safety): dacă avem ID de echipament, acesta trebuie să fie valid în locația curentă.
      if (!isMultiEquipment && formData.echipamentId) {
        const match = availableEquipments.find((e) => e.id === formData.echipamentId)
        if (!match) {
          setError("Echipamentul selectat nu mai este valid pentru locația curentă. Re-selectați echipamentul.")
          toast({
            title: "Echipament invalid",
            description: "Echipamentul selectat nu a fost găsit în lista locației. Re-selectați echipamentul.",
            variant: "destructive",
          })
          return
        }
        if ((formData.echipamentCod && formData.echipamentCod !== match.cod) || (formData.echipament && formData.echipament !== match.nume)) {
          setError("Date inconsistente pentru echipament. Re-selectați echipamentul pentru a confirma.")
          toast({
            title: "Date echipament inconsistente",
            description: "Pentru siguranță, re-selectați echipamentul înainte de salvare.",
            variant: "destructive",
          })
          return
        }
      }

      // Verificăm dacă există lucrări active pe echipamentul selectat
      if (!isEdit && !isMultiEquipment) {
        const equipmentId = String(formData.echipamentId || "")
        const equipmentCod = String(formData.echipamentCod || "")
        const equipmentName = String(formData.echipament || "")
        const currentExisting =
          existingWorkOnEquipment.length > 0
            ? existingWorkOnEquipment
            : (equipmentId || equipmentCod || equipmentName)
              ? await checkExistingWorkOrders(equipmentId, equipmentCod, equipmentName)
              : []
        if (currentExisting.length > 0) {
          setError("Nu puteți crea un tichet nou pe acest echipament. Există deja tichete active pe acest echipament.")
          toast({
            title: "Eroare",
            description: "Nu puteți crea un tichet nou pe acest echipament. Există deja tichete active pe acest echipament.",
            variant: "destructive",
          })
          return
        }
      }

      if (!isEdit && existingWorkOnEquipment.length > 0) {
        setError("Nu puteți crea un tichet nou pe acest echipament. Există deja tichete active pe acest echipament.")
        toast({
          title: "Eroare",
          description: "Nu puteți crea un tichet nou pe acest echipament. Există deja tichete active pe acest echipament.",
          variant: "destructive",
        })
        return
      }

      // Verificăm dacă locația lucrării corespunde cu locația contractului (dacă este lucrare cu contract)
      if (formData.contract && formData.tipLucrare === "Intervenție în contract") {
        try {
          const contractDoc = await getDoc(doc(db, "contracts", formData.contract))
          if (contractDoc.exists()) {
            const contractData = contractDoc.data()
            if (isContractSuspended(contractData)) {
              setError(SUSPENDED_CONTRACT_MESSAGE)
              toast({
                title: "Contract suspendat",
                description: SUSPENDED_CONTRACT_MESSAGE,
                variant: "destructive",
              })
              return
            }
            const contractLocation = contractData.locatie
            
            // Dacă contractul are o locație specificată, verificăm că locația lucrării este aceeași
            if (contractLocation && contractLocation !== formData.locatie) {
              setError(`Contractul selectat este valid doar pentru locația "${contractLocation}". Tichetul are setată locația "${formData.locatie}".`)
              toast({
                title: "Eroare - Locație incorectă",
                description: `Contractul selectat este valid doar pentru locația "${contractLocation}". Nu puteți crea un tichet cu acest contract pentru o altă locație.`,
                variant: "destructive",
              })
              return
            }
          }
        } catch (error) {
          console.error("Eroare la verificarea contractului:", error)
          setError("Nu s-a putut verifica contractul. Vă rugăm să încercați din nou.")
          toast({
            title: "Eroare",
            description: "Nu s-a putut verifica contractul.",
            variant: "destructive",
          })
          return
        }
      }

      setIsSubmitting(true)

      try {
        // PĂSTRĂM EXACT ACEEAȘI STRUCTURĂ DE DATE CA ÎNAINTE
        // Pentru lucrări noi: setăm ora la 00:00 pentru data intervenției
        let dataInterventieFormatted = ""
        if (dataInterventie) {
          if (isEdit) {
            // Pentru editare: păstrăm data+ora existentă
            dataInterventieFormatted = formatDateTime24(dataInterventie)
          } else {
            // Pentru lucrări noi: setăm ora la 00:00 pentru a păstra structura
            const dateOnly = new Date(dataInterventie)
            dateOnly.setHours(0, 0, 0, 0)
            dataInterventieFormatted = formatDateTime24(dateOnly)
          }
        }

        // Derivăm ID-uri stabile (când sunt disponibile) pentru client/locație și emailul persoanei de contact.
        // IMPORTANT: sunt opționale și nu rup compatibilitatea pentru lucrările vechi.
        const derivedClientId = selectedClient?.id ? String(selectedClient.id) : undefined
        const derivedLocationId = formData.locationId || selectedLocatie?.id

        const updatedData: Partial<Lucrare> = {
          dataEmiterii: dataEmiterii ? formatDateTime24(dataEmiterii) : "",
          dataInterventie: dataInterventieFormatted,
          tipLucrare: formData.tipLucrare,
          tehnicieni: formData.tehnicieni,
          client: formData.client,
          locatie: formData.locatie,
          echipament: formData.echipament,
          descriere: formData.descriere,
          persoanaContact: formData.persoanaContact,
          telefon: formData.telefon,
          // New optional stable fields
          ...(derivedClientId ? { clientId: derivedClientId } : {}),
          ...(derivedLocationId ? { locationId: derivedLocationId } : {}),
          ...(formData.contactId ? { contactId: formData.contactId } : {}),
          ...(formData.contactSync ? { contactSync: formData.contactSync } : {}),
          ...(formData.persoanaContactEmail !== undefined ? { persoanaContactEmail: formData.persoanaContactEmail } : {}),
          statusLucrare: formData.statusLucrare,
          statusFacturare: formData.statusFacturare,
          contract: formData.contract,
          contractNumber: formData.contractNumber,
          defectReclamat: formData.defectReclamat,
          defectReclamatHistory: formData.defectReclamatHistory,
          // Include all contact persons from the selected location
          persoaneContact: formData.persoaneContact || persoaneContact,
          echipamentId: formData.echipamentId,
          echipamentCod: formData.echipamentCod,
        }

        await onSubmit({
          ...updatedData,
          ...(!isEdit && formData.tipLucrare === "Instalare" ? { installationComment: formData.installationComment } : {}),
        })
      } finally {
        setIsSubmitting(false)
      }
    }

    // Add buttons at the end if onSubmit and onCancel are provided
    // Adăugăm un efect pentru a actualiza persoanele de contact când se schimbă locația selectată
    // și pentru a menține starea când se schimbă alte câmpuri
    useEffect(() => {
      if (selectedLocatie) {
        console.log("Locație selectată (effect):", selectedLocatie)
        if (selectedLocatie.persoaneContact) {
          console.log("Persoane de contact (effect):", selectedLocatie.persoaneContact)
          setPersoaneContact([...(selectedLocatie.persoaneContact || [])].sort((a, b) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))

          // Client refreshes must not replace the open edit draft's saved contact list.
          if (!protectContactDraft && handleCustomChange) {
            handleCustomChange("persoaneContact", selectedLocatie.persoaneContact)
          }
        }
        // Activăm afișarea acordeonului și nu-l dezactivăm niciodată după ce a fost activat
        setShowContactAccordion(true)
      }
    }, [selectedLocatie, handleCustomChange, protectContactDraft])

    // Modificăm efectul pentru a încărca persoanele de contact când se încarcă datele inițiale
    // Înlocuim efectul existent de la linia ~700 cu această versiune îmbunătățită:

    // Adăugăm un efect pentru a actualiza starea când se încarcă datele inițiale
    useEffect(() => {
      if (initialData) {
        console.log("Încărcare date inițiale pentru persoanele de contact:", initialData)

        // Verificăm dacă avem persoane de contact în datele inițiale
        if (initialData.persoaneContact && initialData.persoaneContact.length > 0) {
          console.log("Persoane de contact găsite în datele inițiale:", initialData.persoaneContact)
          setPersoaneContact(initialData.persoaneContact)
          setShowContactAccordion(true)
        } else {
          // Dacă nu avem persoane de contact în datele inițiale, dar avem persoanaContact și telefon,
          // creăm o persoană de contact implicită
          if (initialData.persoanaContact && initialData.telefon) {
            console.log("Creăm persoană de contact implicită din datele inițiale")
            const defaultContact: PersoanaContact = {
              nume: initialData.persoanaContact,
              telefon: initialData.telefon,
              email: "",
              functie: "",
            }
            setPersoaneContact([defaultContact])

            // Actualizăm și formData dacă este necesar
            if (!protectContactDraft && handleCustomChange && (!formData.persoaneContact || formData.persoaneContact.length === 0)) {
              handleCustomChange("persoaneContact", [defaultContact])
            }

            setShowContactAccordion(true)
          }
        }

        // Forțăm afișarea acordeonului în modul de editare
        if (isEdit) {
          setShowContactAccordion(true)
        }
      }
    }, [initialData, handleCustomChange, formData.persoaneContact, isEdit, protectContactDraft])

    // Adăugăm un nou efect pentru a forța încărcarea persoanelor de contact când se încarcă locația
    // Adăugați acest efect după efectul de mai sus:

    // Efect pentru a forța încărcarea persoanelor de contact când se încarcă locația
    useEffect(() => {
      if (selectedClient && formData.locatie && isEdit) {
        console.log("Forțăm încărcarea persoanelor de contact pentru locația:", formData.locatie)

        let locatie: Locatie | undefined
        try { locatie = resolveTicketLocation(selectedClient, formData) as Locatie } catch { /* no guessed location */ }

        if (locatie) {
          console.log("Locație găsită pentru încărcarea persoanelor de contact:", locatie)

          if (locatie.persoaneContact && locatie.persoaneContact.length > 0) {
            console.log("Persoane de contact găsite în locație:", locatie.persoaneContact)
            setPersoaneContact([...(locatie.persoaneContact || [])].sort((a, b) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))

            // Actualizăm și formData dacă este necesar
            if (!protectContactDraft && handleCustomChange && (!formData.persoaneContact || formData.persoaneContact.length === 0)) {
              handleCustomChange("persoaneContact", locatie.persoaneContact)
            }

          } else if (formData.persoanaContact && formData.telefon) {
            // Dacă nu avem persoane de contact în locație, dar avem persoanaContact și telefon în formData,
            // creăm o persoană de contact implicită
            console.log("Creăm persoană de contact implicită din formData")
            const defaultContact: PersoanaContact = {
              nume: formData.persoanaContact,
              telefon: formData.telefon,
              email: "",
              functie: "",
            }
            setPersoaneContact([defaultContact])

            // Actualizăm și formData dacă este necesar
            if (!protectContactDraft && handleCustomChange && (!formData.persoaneContact || formData.persoaneContact.length === 0)) {
              handleCustomChange("persoaneContact", [defaultContact])
            }
          }

          // Forțăm afișarea acordeonului
          setShowContactAccordion(true)
        }
      }
    }, [
      selectedClient,
      formData.locatie,
      isEdit,
      formData.persoanaContact,
      formData.telefon,
      handleCustomChange,
      handleSelectChange,
      protectContactDraft,
    ])

    // Adăugăm un efect pentru a afișa erori de încărcare a clienților
    useEffect(() => {
      if (clientiError) {
        console.error("Eroare la încărcarea clienților:", clientiError)
        toast({
          title: "Eroare",
          description: "A apărut o eroare la încărcarea listei de clienți. Vă rugăm să reîncărcați pagina.",
          variant: "destructive",
        })
      }
    }, [clientiError])

    // Înlocuiți funcția handleCancel cu:
    const handleFormCancel = () => {
      handleCancel2(onCancel)
    }

    // Function to handle close attempt
    const handleCloseAttempt = () => {
      if (formModified) {
        setShowCloseAlert(true)
      } else if (onCancel) {
        onCancel()
      }
    }

    // Function to confirm close
    const confirmClose = () => {
      setShowCloseAlert(false)
      if (onCancel) {
        onCancel()
      }
    }

    // Function to cancel close
    const cancelClose = () => {
      setShowCloseAlert(false)
    }

    // Adaugă acest efect special pentru a forța încărcarea și selecția echipamentului la editare
    useEffect(() => {
      // Rulăm acest efect doar în modul de editare și când avem date inițiale
      if (isEdit && initialData && selectedClient && formData.locatie) {
        console.log("LucrareForm - Forțăm încărcarea și selecția echipamentului la editare")

        // Găsim locația selectată
        let locatie: Locatie | undefined
        try { locatie = resolveTicketLocation(selectedClient, formData) as Locatie } catch { /* no guessed location */ }

        if (locatie && locatie.echipamente && locatie.echipamente.length > 0) {
          console.log("LucrareForm - Locație găsită cu echipamente:", locatie.echipamente.length)

          // Actualizăm lista de echipamente disponibile
          setAvailableEquipments([...(locatie.echipamente || [])].sort((a, b) => (a.nume || "").localeCompare(b.nume || "", "ro", { sensitivity: "base" })))
          setEquipmentsLoaded(true)

          // Resetăm flag-urile pentru a permite o nouă încercare de selecție
          setTriedFindByName(false)
          setTriedSelectEquipment(false)

          // Verificăm dacă avem un echipament în datele inițiale
          if (initialData.echipament) {
            console.log("LucrareForm - Echipament în datele inițiale:", initialData.echipament)

            // Căutăm echipamentul după ID
            if (initialData.echipamentId) {
              const equipment = locatie.echipamente.find((e) => e.id === initialData.echipamentId)
              if (equipment) {
                console.log("LucrareForm - Echipament găsit după ID:", equipment)
                // Nu este nevoie să facem nimic, CustomEquipmentSelect va găsi echipamentul după ID
              } else {
                console.log("LucrareForm - Echipamentul cu ID", initialData.echipamentId, "nu a fost găsit")

                // Încercăm să găsim echipamentul după nume
                const equipmentByName = locatie.echipamente.find((e) => e.nume === initialData.echipament)
                if (equipmentByName) {
                  console.log("LucrareForm - Echipament găsit după nume:", equipmentByName)

                  // Actualizăm ID-ul echipamentului în formData
                  if (handleCustomChange) {
                    handleCustomChange("echipamentId", equipmentByName.id)
                    handleCustomChange("echipamentCod", equipmentByName.cod)
                  }
                }
              }
            } else {
              // Nu avem ID, încercăm să găsim echipamentul după nume
              const equipmentByName = locatie.echipamente.find((e) => e.nume === initialData.echipament)
              if (equipmentByName) {
                console.log("LucrareForm - Echipament găsit după nume:", equipmentByName)

                // Actualizăm ID-ul echipamentului în formData
                if (handleCustomChange) {
                  handleCustomChange("echipamentId", equipmentByName.id)
                  handleCustomChange("echipamentCod", equipmentByName.cod)
                }
              }
            }
          }
        }
      }
    }, [isEdit, initialData, selectedClient, formData.locatie, handleCustomChange])

    return (
      <div className="modal-calendar-container">
        {error && <div className="text-red-500 mb-4">{error}</div>}
        <div className="grid gap-4 py-4">
          {/* Data Emiterii - Setată automat și nemodificabilă */}
          <div className="space-y-2">
            <label htmlFor="dataEmiterii" className="text-sm font-medium flex items-center">
              Data Emiterii
              <span className="ml-2 text-xs text-muted-foreground bg-gray-100 px-2 py-0.5 rounded">Automată</span>
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="sm:w-2/3">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full justify-start text-left font-normal opacity-90 cursor-not-allowed"
                  disabled
                >
                  <CalendarIcon className="mr-2 h-4 w-4" />
                  {safeDate(dataEmiterii) ? safeFormatUiDate(safeDate(dataEmiterii)) : "Data curentă"}
                </Button>
              </div>
              <div className="relative sm:w-1/3">
                <Input
                  type="text"
                  value={formatTime24(safeDate(dataEmiterii) || new Date())}
                  className="cursor-not-allowed opacity-90"
                  disabled
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Data și ora emiterii sunt setate automat cu data curentă</p>
          </div>

          {/* 1. Data când se solicită intervenția (fără oră în UI, dar cu ora în baza de date) */}
          <div className="space-y-2">
            <label htmlFor="dataInterventie" className="text-sm font-medium">
              Data la care se solicită intervenția *
            </label>
            <div className="w-full">
              <Popover open={dateInterventieOpen} onOpenChange={setDateInterventieOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    className={`w-full justify-start text-left font-normal ${hasError("dataInterventie") ? errorStyle : ""}`}
                  >
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {safeDate(dataInterventie) ? safeFormatUiDate(safeDate(dataInterventie)) : <span>Selectați data</span>}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start" sideOffset={4}>
                  <CustomDatePicker
                    selectedDate={safeDate(dataInterventie)}
                    onDateChange={handleDateInterventieSelect}
                    onClose={() => setDateInterventieOpen(false)}
                    hasError={hasError("dataInterventie")}
                  />
                </PopoverContent>
              </Popover>
            </div>
            <p className="text-xs text-muted-foreground">
            Data la care se solicită intervenția
            </p>
          </div>

             {/* 2. Tipul de intervenție */}
             <div className="space-y-2">
            <label htmlFor="tipLucrare" className="text-sm font-medium">
              Tip Intervenție *
            </label>
            <Select 
              value={formData.tipLucrare} 
              onValueChange={(value) => { if (isReintervention) return; handleSelectChange("tipLucrare", value) }}
              disabled={isReintervention}
            >
              <SelectTrigger id="tipLucrare" className={`${hasError("tipLucrare") ? errorStyle : ""} ${isReintervention ? 'opacity-60 cursor-not-allowed' : ''}`}>
                <SelectValue placeholder="Selectați tipul intervenției" />
              </SelectTrigger>
              <SelectContent>
                {(dynamicWorkTypes && dynamicWorkTypes.length
                  ? dynamicWorkTypes.map((it) => it.name).filter(
                      (name) => name !== WORK_TYPES.OFFER && name !== WORK_TYPES.CONTRACTING,
                    )
                  : WORK_TYPE_OPTIONS
                ).map((option) => (
                  <SelectItem key={option} value={option}>
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {formData.tipLucrare === "Intervenție în garanție" && (
              <p className="text-xs text-amber-600 mt-1">
                Notă: Garanția nu poate depăși 24 de luni de la instalare. Există cazuri cu 12 luni și cazuri cu 24
                luni de la predare.
              </p>
            )}
          </div>

          {/* 3. Client */}
          <div className="space-y-2">
            <label htmlFor="client" className="text-sm font-medium">
              Client *
            </label>
            <div className="flex flex-col gap-2">
              <div className="flex gap-2">
                <Popover open={isClientDropdownOpen && !associationLocked} onOpenChange={setIsClientDropdownOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      role="combobox"
                      aria-expanded={isClientDropdownOpen}
                      className={`w-full justify-between ${hasError("client") ? errorStyle : ""} ${associationLocked ? 'opacity-60 cursor-not-allowed' : ''}`}
                      disabled={associationLocked}
                      onKeyDown={(e) => {
                        // Deschidem și inițializăm navigarea cu tastatura
                        if ((e.key === 'ArrowDown' || e.key === 'Enter') && !isClientDropdownOpen) {
                          e.preventDefault()
                          setIsClientDropdownOpen(true)
                          setClientActiveIndex(filteredClients.length > 0 ? 0 : -1)
                        }
                      }}
                    >
                      {formData.client || "Selectați clientul"}
                      <span className="ml-2 opacity-50">▼</span>
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-full p-0" align="start">
                    <div className="p-2">
                      <Input
                        placeholder="Căutare client..."
                        value={clientSearchTerm}
                        onChange={(e) => setClientSearchTerm(e.target.value)}
                        className="mb-2"
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowDown') {
                            e.preventDefault()
                            if (filteredClients.length === 0) return
                            setClientActiveIndex((prev) => {
                              const next = (prev + 1) % filteredClients.length
                              return next
                            })
                          } else if (e.key === 'ArrowUp') {
                            e.preventDefault()
                            if (filteredClients.length === 0) return
                            setClientActiveIndex((prev) => {
                              const next = prev <= 0 ? filteredClients.length - 1 : prev - 1
                              return next
                            })
                          } else if (e.key === 'Enter') {
                            e.preventDefault()
                            const idx = clientActiveIndex >= 0 ? clientActiveIndex : (filteredClients.length > 0 ? 0 : -1)
                            if (idx >= 0) {
                              const client = filteredClients[idx]
                              handleClientChange(client.id!)
                              setIsClientDropdownOpen(false)
                              setClientSearchTerm("")
                              setClientActiveIndex(-1)
                            }
                          } else if (e.key === 'Escape') {
                            e.preventDefault()
                            setIsClientDropdownOpen(false)
                          }
                        }}
                      />
                      <div ref={clientListRef} className="max-h-[200px] overflow-y-auto">
                        {loadingClienti ? (
                          <div className="flex items-center justify-center p-4">
                            <Loader2 className="h-4 w-4 animate-spin mr-2" />
                            <span>Se încarcă clienții...</span>
                          </div>
                        ) : filteredClients.length > 0 ? (
                          filteredClients.map((client, index) => {
                            const norm = (s?: string) => String(s || '').toLowerCase()
                            const term = clientSearchTerm.toLowerCase()
                            const matchedLocation = Array.isArray((client as any).locatii)
                              ? (client as any).locatii.find((loc: any) => norm(loc?.nume).includes(term) || norm(loc?.adresa).includes(term))
                              : undefined
                            return (
                            <div
                              key={client.id}
                              data-index={index}
                              className={`px-2 py-1 cursor-pointer rounded ${
                                formData.client === client.nume ? "bg-blue-50 text-blue-600" : (clientActiveIndex === index ? "bg-gray-100" : "hover:bg-gray-100")
                              }`}
                              onClick={() => {
                                handleClientChange(client.id!)
                                setIsClientDropdownOpen(false)
                                setClientSearchTerm("")
                              }}
                              onMouseEnter={() => setClientActiveIndex(index)}
                            >
                              <div className="flex flex-col">
                                <span>{client.nume}</span>
                                {matchedLocation && (
                                  <span className="text-xs text-muted-foreground">locație: {matchedLocation.nume || matchedLocation.adresa}</span>
                                )}
                              </div>
                            </div>
                            )
                          })
                        ) : (
                          <div className="p-2 text-center text-sm text-muted-foreground">
                            {clientSearchTerm ? "Nu s-au găsit clienți" : "Nu există clienți disponibili"}
                          </div>
                        )}
                      </div>
                    </div>
                  </PopoverContent>
                </Popover>
                <Button variant="outline" size="icon" onClick={() => openClientWindow("add")} disabled={associationLocked}>
                  <Plus className="h-4 w-4" />
                </Button>
              </div>
              {selectedClient && (
                <div className="text-xs text-muted-foreground">
                  Client selectat: <span className="font-medium">{selectedClient.nume}</span>
                  {(selectedClient as any).cif && <span> (CIF: {(selectedClient as any).cif})</span>}
                </div>
              )}
            </div>
          </div>

          {/* 4. Locația */}
          {locatii.length > 0 && (
            <div className="space-y-2">
              <label htmlFor="locatie" className="text-sm font-medium">
                Locație *
              </label>
              <div className="flex gap-2">
                <Select value={formData.locationId || selectedLocatie?.id || formData.locatie} onValueChange={handleLocatieSelect} disabled={associationLocked}>
                  <SelectTrigger id="locatie" className={`${hasError("locatie") ? errorStyle : ""} ${associationLocked ? 'opacity-60 cursor-not-allowed' : ''}`}>
                    <SelectValue placeholder="Selectați locația" />
                  </SelectTrigger>
                  <SelectContent>
                    {locatii.map((loc, index) => (
                      <SelectItem key={loc.id || index} value={loc.id || loc.nume}>
                        {loc.nume}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {selectedClient && (
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={handleAddLocationToClient}
                    disabled={associationLocked}
                    title="Adaugă locație nouă la client"
                    className="shrink-0"
                  >
                    <Plus className="h-4 w-4" />
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Selectați locația clientului pentru acest tichet, apoi contactul, mai jos, la «Contact pentru tichet».
              </p>
            </div>
          )}

          {/* 5. Echipamentul – ascundem complet pentru Revizie */}
          {!isMultiEquipment && (
            <div className="space-y-2">
              <label htmlFor="echipament" className="text-sm font-medium">
                Echipament
              </label>
              <CustomEquipmentSelect
                key={`equipment-select-${formData.locatie}-${availableEquipments.length}`}
                equipments={selectableEquipments}
                value={formData.echipamentId || ""}
                onSelect={handleEquipmentSelect}
                disabled={!formData.locatie || equipmentLocked}
                placeholder={formData.locatie ? "Selectați echipamentul" : "Selectați mai întâi o locație"}
                emptyMessage={
                  formData.locatie ? "Nu există echipamente pentru această locație" : "Selectați mai întâi o locație"
                }
                fallbackName={formData.echipament}
              />
              {revisionEquipmentState && (
                <p role={revisionEquipmentState.message ? "alert" : "status"} className="text-xs text-amber-700">
                  {revisionEquipmentState.message || (revisionEquipmentState.ids.length > 1
                    ? "Selectați echipamentul din revizia originală pentru care solicitați reintervenția."
                    : "Echipamentul a fost preluat din revizia originală.")}
                </p>
              )}
              {availableEquipments.length === 0 && formData.locatie && equipmentsLoaded && (
                <div>
                  <p className="text-xs text-amber-600">
                    Nu există echipamente definite pentru această locație. Puteți adăuga echipamente din secțiunea de
                    gestionare a clientului.
                  </p>
                  <p className="text-xs text-gray-500 mt-1">Locație selectată: {formData.locatie}</p>
                </div>
              )}
              {selectableEquipments.length > 0 && (
                <p className="text-xs text-green-600">
                  {selectableEquipments.length} echipamente disponibile pentru această locație
                </p>
              )}

              {!isEdit && recentInterventionSuggestions.length > 0 && (
                <Alert className="mt-3 border-amber-200 bg-amber-50">
                  <LightbulbIcon className="h-4 w-4 text-amber-600" />
                  <AlertDescription>
                    <div className="space-y-2 text-amber-900">
                      <p className="font-semibold">Posibilă reintervenție pe acest echipament</p>
                      <p className="text-sm">
                        Echipamentul are {recentInterventionSuggestions.length} intervenție/intervenții finalizate în ultimele 90 de zile.
                        Verificați istoricul înainte de salvare.
                      </p>
                      <div className="space-y-1">
                        {recentInterventionSuggestions.slice(0, 3).map((work) => (
                          <div key={work.id} className="rounded border border-amber-200 bg-white/70 p-2 text-sm">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <div className="font-medium">
                                  {work.nrDisplay} · {safeFormatUiDate(work.date)}
                                </div>
                                <Badge
                                  variant="outline"
                                  className={
                                    work.matchType === "same_cause"
                                      ? "border-red-300 bg-red-50 text-red-700"
                                      : work.matchType === "similar_cause"
                                        ? "border-amber-300 bg-amber-100 text-amber-800"
                                        : "border-slate-300 bg-slate-50 text-slate-700"
                                  }
                                >
                                  {work.matchType === "same_cause"
                                    ? "Aceeași cauză"
                                    : work.matchType === "similar_cause"
                                      ? `Cauză similară (${Math.round(work.matchScore * 100)}%)`
                                      : "Intervenție recentă"}
                                </Badge>
                              </div>
                              <Button
                                asChild
                                variant="outline"
                                size="sm"
                                className="h-6 px-2 text-xs"
                              >
                                <Link href={`/dashboard/lucrari/${work.id}`}>
                                  Deschide tichet
                                </Link>
                              </Button>
                            </div>
                            {work.matchReason && <div className="mt-1 text-xs text-amber-900">{work.matchReason}</div>}
                            <div className="mt-1 text-xs">
                              <span className="font-medium">Cauză:</span> {work.cauzaPrincipalaDefect || "nespecificată"}
                            </div>
                            {work.defectReclamat && (
                              <div className="mt-1 line-clamp-2 text-xs text-amber-800">
                                <span className="font-medium">Defect:</span> {work.defectReclamat}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  </AlertDescription>
                </Alert>
              )}
              
              {/* Avertisment pentru lucrări active existente */}
              {!isEdit && existingWorkOnEquipment.length > 0 && (
                <Alert variant="destructive" className="mt-3">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>
                    <div className="space-y-2">
                      <p className="font-semibold">
                        ⚠️ ATENȚIE: Există {existingWorkOnEquipment.length} {existingWorkOnEquipment.length === 1 ? 'tichet activă' : 'tichete active'} pe acest echipament!
                      </p>
                      <p className="text-sm">
                        Nu puteți crea un tichet nou pe acest echipament până când tichetele active nu sunt finalizate.
                      </p>
                      <div className="space-y-1 mt-2">
                        <p className="text-sm font-medium">Tichete active:</p>
                        {existingWorkOnEquipment.map((work: ActiveWorkSummary, index: number) => (
                          <div key={work.id || index} className="text-sm bg-white/50 p-2 rounded border border-red-200">
                            <div className="mb-1 flex items-center justify-between gap-2">
                              <p><strong>Tichet:</strong> {work.nrDisplay}</p>
                              <div className="flex items-center gap-2">
                                {currentWorkOrderId && work.id === currentWorkOrderId && (
                                  <Badge variant="outline" className="text-[10px] bg-amber-50 text-amber-800 border-amber-200">
                                    acest tichet
                                  </Badge>
                                )}
                                <Button
                                  asChild
                                  variant="outline"
                                  size="sm"
                                  className="h-6 px-2 text-xs"
                                >
                                  <Link href={`/dashboard/lucrari/${work.id}`}>
                                    Deschide tichet
                                  </Link>
                                </Button>
                              </div>
                            </div>
                            <p><strong>Status:</strong> {work.statusLucrare || 'N/A'}</p>
                            <p><strong>Data:</strong> {work.dataInterventie || 'N/A'}</p>
                            <p><strong>Tehnician:</strong> {Array.isArray(work.tehnicieni) ? work.tehnicieni.join(', ') : 'N/A'}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  </AlertDescription>
                </Alert>
              )}
              
              {/* Loading indicator pentru verificarea echipamentelor */}
              {checkingEquipment && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground mt-2">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Verificăm echipamentul...</span>
                </div>
              )}
              {checkingRecentInterventions && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground mt-2">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Verificăm intervențiile recente...</span>
                </div>
              )}
            </div>
          )}

          {/* Setări dinamice (legate la dialogul Lucrare Nouă) */}
          <div className="space-y-2">
            {formData.contactSelectionRequired && (formData.contactSelectionMessage || !formData.contactId) && (
              <p role="alert" className="text-sm text-amber-700">
                {formData.contactSelectionMessage || (formData.locationId ? "Selectați contactul actual." : "Selectați locația și contactul actual.")}
              </p>
            )}
            <label htmlFor="ticket-contact" className="text-sm font-medium">Contact pentru tichet</label>
            <Select value={formData.contactId || ""} onValueChange={handleContactSelect} disabled={formData.contactSelectionRequired && !formData.locationId}>
              <SelectTrigger id="ticket-contact"><SelectValue placeholder="Selectați contactul" /></SelectTrigger>
              <SelectContent>
                {ticketContactSelectOptions(selectedClient || {}, selectedLocatie || {}, formData.contactId).map(contact => (
                  <SelectItem key={contact.id} value={contact.id!}>{contact.nume} — {contact.telefon} — {contact.email}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {protectContactDraft && <Button type="button" variant="outline" size="sm" className="h-auto max-w-full whitespace-normal py-2 text-left" disabled={!formData.contactId} onClick={() => handleContactSelect(formData.contactId!)}>
              Preia datele actuale ale contactului
            </Button>}
            {protectContactDraft && <Button type="button" variant="outline" size="sm" className="h-auto max-w-full whitespace-normal py-2 text-left" disabled={!selectedClient || !selectedLocatie || !formData.contactId} onClick={() => {
              if (!selectedClient || !handleCustomChange) return
              try {
                const current = freshReinterventionContact(selectedClient, formData)
                for (const field of ["client", "locatie", "persoanaContact", "telefon", "persoanaContactEmail", "persoaneContact", "clientId", "locationId", "contactId", "clientInfo", "contactSync"] as const) {
                  handleCustomChange(field, current[field])
                }
              } catch (error) {
                setError(error instanceof Error ? error.message : "Selectați contactul actual înainte de preluare.")
              }
            }}>
              Înlocuiește excepțiile cu datele actuale ale clientului
            </Button>}
            <p className="text-xs text-muted-foreground">Modificările de mai jos se aplică numai acestui tichet.</p>
            <Input aria-label="Nume contact tichet" value={formData.persoanaContact} onChange={event => handleSelectChange("persoanaContact", event.target.value)} />
            <Input aria-label="Telefon contact tichet" value={formData.telefon} onChange={event => handleSelectChange("telefon", event.target.value)} />
            <Input aria-label="Email contact tichet" value={formData.persoanaContactEmail || ""} onChange={event => handleCustomChange?.("persoanaContactEmail", event.target.value)} />
          </div>
          <div className="space-y-2">
            <DynamicDialogFields
              targetId="dialogs.work.new"
              values={(formData as any)?.customFields}
              onChange={(fieldKey, value) => {
                if (handleCustomChange) {
                  const next = { ...(formData as any)?.customFields, [fieldKey]: value }
                  handleCustomChange("customFields", next)
                }
              }}
            />
          </div>

       
          
          {/* Revizie: listă echipamente multi-select pentru locația aleasă */}
          {isMultiEquipment && (
            <div className="space-y-2">
              <label className="text-sm font-medium">Echipamente pentru {formData.tipLucrare === "Instalare" ? "instalare" : "revizie"}</label>
              {!formData.locatie ? (
                <p className="text-xs text-muted-foreground">
                  Selectați mai întâi o locație pentru a afișa echipamentele disponibile.
                </p>
              ) : (
                <>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      placeholder="Caută după nume sau cod..."
                      value={equipSearch}
                      onChange={(e) => setEquipSearch(e.target.value)}
                    />
                    <Button type="button" variant="outline" onClick={toggleAllEquipments}>
                      {(() => {
                        const selectableIds = availableEquipments
                          .map((e) => e.id!)
                          .filter((id) => Boolean(id) && !isRecentRevisionBlocked(id))
                        return selectableIds.length > 0 &&
                          selectableIds.every((id) => (formData.equipmentIds || []).includes(id))
                          ? "Deselectează toate"
                          : "Selectează toate"
                      })()}
                    </Button>
                  </div>
                  {/* Rândul își păstrează locul: altfel lista se mută sub mouse între două bife. */}
                  {formData.tipLucrare === "Revizie" && (
                    <div className="h-4 text-xs text-muted-foreground" aria-live="polite">
                      {loadingRecentRevisionHits && (
                        <div className="flex items-center gap-2">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>Verificăm reviziile efectuate recent...</span>
                        </div>
                      )}
                    </div>
                  )}
                  <div className="max-h-56 overflow-auto border rounded-md p-2 bg-muted/30">
                    {(availableEquipments || [])
                      .filter((e) => {
                        const q = equipSearch.trim().toLowerCase()
                        if (!q) return true
                        return (
                          (e.nume || "").toLowerCase().includes(q) ||
                          (e.cod || "").toLowerCase().includes(q) ||
                          (e.model || "").toLowerCase().includes(q)
                        )
                      })
                      .map((e) => {
                        const checked = (formData.equipmentIds || []).includes(e.id || "")
                        const recentHit = formData.tipLucrare === "Revizie" && e.id ? recentRevisionHits[e.id] : undefined
                        const locked = Boolean(e.id && (isRecentRevisionBlocked(e.id) || (isInstallationV1(initialData) && installationLockedIds.includes(e.id))))
                        return (
                          <label
                            key={e.id}
                            className={`flex items-start gap-2 rounded border p-2 transition-colors ${
                              recentHit
                                ? "border-green-200 bg-green-50"
                                : "border-transparent hover:bg-white"
                            } ${locked ? "cursor-not-allowed opacity-90" : ""}`}
                          >
                            <Checkbox
                              checked={checked}
                              disabled={locked}
                              onCheckedChange={() => e.id && toggleEquipmentId(e.id)}
                            />
                            <div className="min-w-0 flex-1 text-sm">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium">{e.nume}</span>
                                {recentHit && (
                                  <Badge className="bg-green-600 text-white hover:bg-green-600">
                                    Revizie efectuată
                                  </Badge>
                                )}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                {e.cod} {e.model ? `• ${e.model}` : ""}
                              </div>
                              {recentHit && (
                                <div className="mt-1 text-xs text-green-800">
                                  Ultima revizie: {recentHit.dateLabel}
                                  {recentHit.nrDisplay ? `, tichet ${recentHit.nrDisplay}` : ""}
                                  {locked ? ` - blocat ${RECENT_REVISION_BLOCK_DAYS} zile` : ""}
                                </div>
                              )}
                            </div>
                          </label>
                        )
                      })}
                    {availableEquipments.length === 0 && (
                      <div className="text-sm text-muted-foreground">Nu există echipamente pentru această locație</div>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Selectate: {(formData.equipmentIds || []).length} / {availableEquipments.length}
                  </p>
                </>
              )}
            </div>
          )}

          {/* Afișarea informațiilor de garanție pentru "Intervenție în garanție" */}
          {formData.tipLucrare === "Intervenție în garanție" && selectedEquipment && (
            <Card className="p-4 border rounded-md bg-gradient-to-r from-blue-50 to-indigo-50">
              <div className="flex items-center gap-2 mb-3">
                <div className="h-5 w-5 rounded-full bg-blue-500 flex items-center justify-center">
                  <span className="text-white text-xs font-bold">G</span>
                </div>
                <h3 className="text-md font-medium text-blue-900">Informații Garanție Echipament</h3>
              </div>

              {warrantyInfo ? (
                <div className="space-y-3">
                  {/* Status garanție */}
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-gray-700">Status garanție:</span>
                    <Badge className={warrantyInfo.statusBadgeClass}>
                      {warrantyInfo.statusText}
                    </Badge>
                  </div>

                  {/* Informații detaliate despre garanție */}
                  {warrantyInfo.hasWarrantyData && (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                        <div>
                          <span className="font-medium text-gray-700">Data instalării:</span>
                          <p className="text-gray-600">{warrantyInfo.installationDate || "Nedefinită"}</p>
                        </div>
                        <div>
                          <span className="font-medium text-gray-700">Perioada garanție:</span>
                          <p className="text-gray-600">{warrantyInfo.warrantyMonths} luni</p>
                        </div>
                        <div>
                          <span className="font-medium text-gray-700">Garanția expiră:</span>
                          <p className="text-gray-600">{warrantyInfo.warrantyExpires || "Nedefinită"}</p>
                        </div>
                        <div>
                          <span className="font-medium text-gray-700">Zile rămase:</span>
                          <p className={`font-medium ${warrantyInfo.isInWarranty ? 'text-green-600' : 'text-red-600'}`}>
                            {warrantyInfo.isInWarranty ? warrantyInfo.daysRemaining : 0} zile
                          </p>
                        </div>
                      </div>

                      {/* Mesaj despre status garanție */}
                      <div className="mt-3 p-3 rounded-md bg-white border">
                        <p className="text-sm text-gray-700">{warrantyInfo.warrantyMessage}</p>
                      </div>

                      {/* Avertisment pentru echipamente fără garanție explicit setată */}
                      {!warrantyInfo.hasExplicitWarranty && (
                        <div className="mt-2 p-3 rounded-md bg-yellow-50 border border-yellow-200">
                          <div className="flex items-start justify-between">
                            <p className="text-xs text-yellow-800 flex items-center flex-1">
                              <span className="mr-1">⚠️</span>
                              Acest echipament nu are perioada de garanție explicit setată. Se folosește valoarea implicită de 12 luni.
                            </p>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={handleOpenEditEquipmentDialog}
                              className="ml-2 h-6 px-2 text-xs bg-white hover:bg-yellow-100 border-yellow-300"
                            >
                              Editează echipament
                            </Button>
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  {/* Mesaj de eroare dacă nu se poate calcula garanția */}
                  {!warrantyInfo.hasWarrantyData && (
                    <div className="p-3 rounded-md bg-red-50 border border-red-200">
                      <p className="text-sm text-red-700">{warrantyInfo.warrantyMessage}</p>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-center py-4 text-gray-500">
                  <p className="text-sm">Selectați un echipament pentru a afișa informațiile de garanție</p>
                </div>
              )}
            </Card>
          )}

          {/* 6. Contractul */}
          {(formData.tipLucrare === "Intervenție în contract" || formData.tipLucrare === "Contractare") && (
            <div className="space-y-2">
              <label htmlFor="contract" className="text-sm font-medium">
                Contract *
              </label>
              <ContractSelect
                value={formData.contract || ""}
                onChange={(value, contractNumber, contractType) => {
                  handleSelectChange("contract", value)
                  handleSelectChange("contractNumber", contractNumber || "")
                  handleSelectChange("contractType", contractType || "")
                }}
                hasError={hasError("contract")}
                errorStyle={errorStyle}
                clientIdFilter={selectedClient?.id}
                locationIdFilter={(selectedLocatie as any)?.id ? String((selectedLocatie as any)?.id) : undefined}
                locationNameFilter={formData.locatie || ""}
                equipmentIdFilter={formData.echipamentId || ""}
                equipmentCodeFilter={formData.echipamentCod || ""}
                includeTypes={formData.tipLucrare === "Intervenție în contract" ? ["Abonament"] : []}
                excludeTypes={formData.tipLucrare === "Intervenție în contract" ? ["La cerere"] : []}
              />
              {formData.contractType && (
                <p className="text-xs text-blue-600">
                  Tip contract: <span className="font-medium">{formData.contractType}</span>
                </p>
              )}
              {formData.tipLucrare === "Intervenție în contract" && (
                <p className="text-xs text-muted-foreground">
                  Intervențiile în contract se pot lansa doar pe contracte de tip <span className="font-medium">Abonament</span> (nu se facturează).
                </p>
              )}
              <p className="text-xs text-muted-foreground">Selectați contractul asociat intervenției</p>
            </div>
          )}

          {/* 7. Tehnicianul alocat */}
          <div className="space-y-2">
            <label htmlFor="tehnicieni" className="text-sm font-medium">
              Tehnician alocat
            </label>
            <div className="flex flex-wrap gap-2 mb-2">
              {formData.tehnicieni.map((tech) => (
                <Badge key={tech} variant="secondary" className="bg-blue-100 text-blue-800">
                  {tech}{" "}
                  <span className="ml-1 cursor-pointer" onClick={() => handleTehnicieniChange(tech)}>
                    ×
                  </span>
                </Badge>
              ))}
            </div>
            <Popover open={technicianSelectOpen} onOpenChange={setTechnicianSelectOpen}>
              <PopoverTrigger asChild>
                <Button
                  id="tehnicieni"
                  variant="outline"
                  role="combobox"
                  aria-expanded={technicianSelectOpen}
                  className="w-full justify-between"
                >
                  {formData.tehnicieni.length > 0
                    ? `${formData.tehnicieni.length} tehnician${formData.tehnicieni.length === 1 ? "" : "i"} selectat${
                        formData.tehnicieni.length === 1 ? "" : "i"
                      }`
                    : "Selectați tehnicienii"}
                  <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-[--radix-popover-trigger-width] p-0">
                <Command>
                  <CommandInput placeholder="Caută tehnician..." />
                  <CommandList className="max-h-[min(24rem,var(--radix-popover-content-available-height))]">
                    {loadingTehnicieni ? (
                      <div className="flex items-center justify-center gap-2 p-3 text-sm text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Se încarcă...</span>
                      </div>
                    ) : (
                      <>
                        <CommandEmpty>Nu există tehnicieni disponibili.</CommandEmpty>
                        {techniciansGroupedForSelect.sectionOrder.map((sectionKey) => {
                          const sectionLabel = techniciansGroupedForSelect.labelByKey.get(sectionKey) || sectionKey
                          const techniciansInSection = techniciansGroupedForSelect.bucket.get(sectionKey) || []
                          if (techniciansInSection.length === 0) return null
                          return (
                            <CommandGroup key={sectionKey} heading={sectionLabel}>
                              {techniciansInSection.map((tehnician: any) => {
                                const displayName = String(tehnician?.displayName || "").trim()
                                if (!displayName) return null
                                const rawIds = tehnician?.technicianGroupIds
                                const gidCount = Array.isArray(rawIds) ? rawIds.length : 0
                                const suffix =
                                  gidCount > 1
                                    ? ` (+${gidCount - 1} grup${gidCount - 1 === 1 ? "" : "uri"})`
                                    : ""
                                const label = `${displayName}${suffix}`
                                const isSelected = formData.tehnicieni.includes(displayName)

                                return (
                                  <CommandItem
                                    key={tehnician.id}
                                    value={`${displayName} ${sectionLabel}`}
                                    onSelect={() => handleTehnicieniChange(displayName)}
                                  >
                                    <Check className={cn("mr-2 h-4 w-4", isSelected ? "opacity-100" : "opacity-0")} />
                                    <span className="min-w-0 flex-1 truncate">{label}</span>
                                  </CommandItem>
                                )
                              })}
                            </CommandGroup>
                          )
                        })}
                      </>
                    )}
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
            <p className="text-xs text-muted-foreground">Puteți selecta mai mulți tehnicieni</p>
          </div>

          {/* 8. Defect reclamat (nu este necesar la Revizie) */}
          {!isEdit && formData.tipLucrare === "Instalare" && (
            <div className="space-y-2">
              <label htmlFor="installationComment" className="text-sm font-medium">Cerințe de instalare / Comentarii</label>
              <Textarea
                id="installationComment"
                placeholder="Instrucțiuni pentru următoarea fișă a tehnicienilor"
                value={formData.installationComment || ""}
                onChange={handleInputChange}
                maxLength={installationCommentMaxLength}
                className="min-h-[80px] resize-y"
              />
            </div>
          )}
          {!isMultiEquipment && (
          <div className="space-y-2">
            {/* Istoric defecte reclamat (read-only) */}
            {Array.isArray(formData.defectReclamatHistory) && formData.defectReclamatHistory.length > 0 && (
              <div className="p-3 border rounded-md bg-gray-50">
                <p className="text-sm font-medium mb-2">Istoric defecte reclamate</p>
                <div className="space-y-1">
                  {formData.defectReclamatHistory.map((val, idx) => (
                    <div key={idx} className="text-sm">
                      <span className="font-medium">
                        {idx === 0 ? "Defect reclamat original" : `Defect reclamat RE${idx}`}: 
                      </span>{" "}
                      <span className="text-gray-700">{val}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <label htmlFor="defectReclamat" className="text-sm font-medium">
              {isReintervention
                ? `Defect reclamat RE${Math.max(1, (formData.defectReclamatHistory?.length || 0))}`
                : "Defect reclamat"}
            </label>
            <Textarea
              id="defectReclamat"
              placeholder="Introduceți defectul reclamat de client"
              value={formData.defectReclamat || ""}
              onChange={handleInputChange}
              className={`min-h-[80px] resize-y ${isReintervention ? 'ring-1 ring-blue-200' : ''}`}
            />
          </div>
          )}

          {/* 9. Notă internă */}
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <label htmlFor="descriere" className="text-sm font-medium">
                Notă internă
              </label>
              {isAdminOrDispatcher && (
                <Badge variant="outline" className="bg-blue-50 text-blue-700">
                  Doar uz intern
                </Badge>
              )}
            </div>
            <Textarea
              id="descriere"
              placeholder="Adăugați sfaturi sau instrucțiuni pentru tehnician (nu vor apărea în raportul final)"
              value={formData.descriere}
              onChange={handleInputChange}
              className="min-h-[100px] resize-y"
              disabled={!isAdminOrDispatcher}
            />
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <LightbulbIcon className="h-3 w-3 text-amber-500" />
              Acest câmp este vizibil doar pentru uz intern și nu va apărea în raportul generat pentru client
            </p>
          </div>

          {/* Secțiunea de persoane de contact - afișată ca card informativ */}
          {showContactAccordion && (
            <Card className="p-4 border rounded-md">
              <div className="flex items-center gap-2 mb-3">
                <Users className="h-5 w-5 text-blue-600" />
                <h3 className="text-md font-medium">Persoane de Contact Asociate</h3>
                <Badge variant="outline" className="ml-2">
                  {persoaneContact.length}
                </Badge>
              </div>

              {persoaneContact.length > 0 ? (
                <div className="space-y-4">
                  {persoaneContact.map((contact, index) => (
                    <div key={index} className="p-3 border rounded-md space-y-2 bg-gray-50">
                      <div className="flex justify-between items-center">
                        <h5 className="text-sm font-medium">{contact.nume}</h5>
                        {contact.functie && (
                          <Badge variant="secondary" className="text-xs">
                            {contact.functie}
                          </Badge>
                        )}
                      </div>

                      <div className="grid grid-cols-1 gap-2">
                        <div className="flex items-center text-sm">
                          <Phone className="h-4 w-4 mr-2 text-muted-foreground" />
                          <span>{contact.telefon || "Fără telefon"}</span>
                        </div>

                        {contact.email && (
                          <div className="flex items-center text-sm">
                            <Mail className="h-4 w-4 mr-2 text-muted-foreground" />
                            <span>{contact.email}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-center py-4 text-muted-foreground">
                  Nu există persoane de contact pentru această locație
                </div>
              )}
              <p className="text-xs text-muted-foreground mt-3">
                Toate persoanele de contact vor fi asociate automat cu acest tichet
              </p>
            </Card>
          )}

          {/* Dialog pentru adăugarea unui client nou */}
          <FloatingWindow
            open={isAddClientDialogOpen}
            onOpenChange={setIsAddClientDialogOpen}
            title="Adaugă Client Nou"
            className="w-[calc(100%-2rem)] max-w-[600px] max-h-[90vh] overflow-y-auto"
          >
            <ClientForm onSuccess={handleClientAdded} onCancel={() => setIsAddClientDialogOpen(false)} />
          </FloatingWindow>

          {/* Dialog pentru editarea clientului selectat */}
          <FloatingWindow
            open={isEditClientDialogOpen}
            onOpenChange={setIsEditClientDialogOpen}
            title={`Editează ${editedClient?.nume} - Adaugă Locații`}
            className="w-[calc(100%-2rem)] max-w-[800px] max-h-[90vh] overflow-y-auto"
          >
            {editedClient && (
              <ClientForm
                mode="edit"
                client={editedClient}
                onSuccess={handleClientEdited}
                onCancel={() => setIsEditClientDialogOpen(false)}
              />
            )}
          </FloatingWindow>

          {/* Dialog pentru editarea echipamentului din cardul de garanție */}
          <FloatingWindow
            open={isEditEquipmentDialogOpen}
            onOpenChange={setIsEditEquipmentDialogOpen}
            title={`Editează Client - ${editedClient?.nume}`}
            description={`Găsiți echipamentul "${equipmentToEdit?.equipment.nume}" în lista de echipamente și editați perioada de garanție.`}
            className="w-[calc(100%-2rem)] max-w-[800px] max-h-[90vh] overflow-y-auto"
          >
            {editedClient && equipmentToEdit && (
              <ClientForm
                mode="edit"
                client={editedClient}
                onSuccess={handleEquipmentEdited}
                onCancel={() => {
                  setIsEditEquipmentDialogOpen(false)
                  setEquipmentToEdit(null)
                }}
              />
            )}
          </FloatingWindow>

          {isEdit && (
            <div className="space-y-2">
              <label htmlFor="statusLucrare" className="text-sm font-medium">
                Status tichet
              </label>
              <div className="flex items-center h-10 px-3 py-2 text-sm border rounded-md bg-muted/50">
                <Badge className={getWorkStatusClass(formData.statusLucrare)}>{formData.statusLucrare === "Finalizat" ? "Raport generat" : formData.statusLucrare}</Badge>
                <span className="ml-2 text-xs text-muted-foreground">Status automatizat</span>
              </div>
              <p className="text-xs text-muted-foreground">
                Statusul tichetului este actualizat automat în funcție de atribuirea tehnicienilor și progresul tichetului
              </p>
              <div className="mt-3 p-3 bg-blue-50 border border-blue-200 rounded-md">
                <p className="text-xs text-blue-700">
                  {/* <strong>Notă:</strong> Statusul facturării se actualizează din pagina de detalii a lucrării după finalizarea și preluarea acesteia de către dispecer. */}
                </p>
              </div>
            </div>
          )}
        </div>

        {(onSubmit || onCancel) && (
          <div className="mt-6">
            {!isEdit && existingWorkOnEquipment.length > 0 && (
              <div className="mb-3 text-sm text-destructive">
                Există deja un tichet activ pentru echipamentul{" "}
                <strong>{selectedEquipment?.nume || formData.echipament || "selectat"}</strong>. Nu puteți salva un tichet nou.
              </div>
            )}
            <div className="flex justify-end space-x-2">
            {/* {onCancel && (
              <Button variant="outline" onClick={handleCloseAttempt}>
                Anulează
              </Button>
            )} */}
            {onSubmit && (
              <Button 
                onClick={handleSubmit} 
                disabled={isSubmitting || (!isEdit && existingWorkOnEquipment.length > 0)}
              >
                {isSubmitting ? (
                  <>
                    <span className="mr-2">⏳</span>
                    Se salvează...
                  </>
                ) : (
                  "Salvează"
                )}
              </Button>
            )}
            </div>
          </div>
        )}

        {/* Unsaved changes dialog */}
        <UnsavedChangesDialog
          open={showDialog}
          onConfirm={pendingUrl === "#cancel" ? confirmCancelAction : confirmNavigation}
          onCancel={cancelNavigation}
        />
        {/* Adăugați dialogul la sfârșitul componentei, înainte de ultimul </div>: */}
        <NavigationPromptDialog open={showPrompt} onConfirm={handleConfirm} onCancel={handleCancel} />
        {/* Close confirmation alert */}
        <AlertDialog open={showCloseAlert} onOpenChange={setShowCloseAlert}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Confirmați închiderea</AlertDialogTitle>
              <AlertDialogDescription>
                Aveți modificări nesalvate. Sunteți sigur că doriți să închideți formularul? Toate modificările vor fi
                pierdute.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={cancelClose}>Anulează</AlertDialogCancel>
              <AlertDialogAction onClick={confirmClose}>Închide</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    )
  },
)

// Add display name for the component
LucrareForm.displayName = "LucrareForm"
