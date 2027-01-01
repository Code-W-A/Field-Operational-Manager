"use client"

import { useState, useEffect, useMemo, useCallback } from "react"
import { DashboardHeader } from "@/components/dashboard-header"
import { DashboardShell } from "@/components/dashboard-shell"
import { Loader2, AlertCircle, Info } from "lucide-react"
import { useMediaQuery } from "@/hooks/use-media-query"
// Tipurile din colecția `logs` folosesc câmpuri RO; folosim any pentru flexibilitate aici
import { Alert, AlertDescription } from "@/components/ui/alert"
import { orderBy, query, collection, getDocs } from "firebase/firestore"
import { db } from "@/lib/firebase/config"
import { DataTable } from "@/components/data-table/data-table"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { toast } from "@/hooks/use-toast"
import { Trash2, CheckSquare, Square } from "lucide-react"
import { deleteLogsBefore, deleteLogsByIds } from "@/lib/firebase/firestore"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { EmailEvent } from "@/lib/firebase/firestore"
import { readMissingEmailTimes, withEmailTimes } from "@/lib/email/email-event-times"
import { UniversalSearch } from "@/components/universal-search"
import { ColumnSelectionButton } from "@/components/column-selection-button"
import { ColumnSelectionModal } from "@/components/column-selection-modal"
import { FilterButton } from "@/components/filter-button"
import { FilterModal, type FilterOption } from "@/components/filter-modal"
import { useTablePersistence } from "@/hooks/use-table-persistence"
import { LogDetailsDialog } from "@/components/log-details-dialog"
import { LogText } from "@/components/log-text"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"

interface OfferErrorReport {
  id: string
  createdAt?: any
  source?: string
  status?: string
  lucrareId?: string
  nrLucrare?: string
  client?: string
  action?: string
  pageState?: string
  userMessage?: string
  technicalMessage?: string
  tokenStatus?: string
  tokenPreview?: string
  browser?: any
  requestMeta?: any
  [key: string]: any
}

interface CrmActivityDashboard {
  id: string
  opportunityId?: string
  actorId?: string
  type?: string
  payload?: Record<string, unknown>
  createdAt?: any
  visibility?: string
  [key: string]: any
}

export default function Loguri() {
  const [activeTab, setActiveTab] = useState("tabel")
  const [activeMainTab, setActiveMainTab] = useState("sistem")
  const [logs, setLogs] = useState<any[]>([])
  const [crmLogs, setCrmLogs] = useState<CrmActivityDashboard[]>([])
  const [crmFiltered, setCrmFiltered] = useState<CrmActivityDashboard[]>([])
  const [crmSearchText, setCrmSearchText] = useState("")
  const [crmLoading, setCrmLoading] = useState(false)
  const [crmLoadError, setCrmLoadError] = useState<string | null>(null)
  const [crmUserMap, setCrmUserMap] = useState<Record<string, string>>({})
  const [selectedCrmLog, setSelectedCrmLog] = useState<CrmActivityDashboard | null>(null)
  const [isCrmDetailsOpen, setIsCrmDetailsOpen] = useState(false)
  const [emailEvents, setEmailEvents] = useState<EmailEvent[]>([])
  const [emailFiltered, setEmailFiltered] = useState<EmailEvent[]>([])
  const [emailTimesMissing, setEmailTimesMissing] = useState(false)
  const [emailFilters, setEmailFilters] = useState<FilterOption[]>([])
  const [emailSearchText, setEmailSearchText] = useState("")
  const [isEmailFilterModalOpen, setIsEmailFilterModalOpen] = useState(false)
  const [selectedEmailEvent, setSelectedEmailEvent] = useState<EmailEvent | null>(null)
  const [isEmailDetailsOpen, setIsEmailDetailsOpen] = useState(false)
  const [offerErrorReports, setOfferErrorReports] = useState<OfferErrorReport[]>([])
  const [offerErrorReportsFiltered, setOfferErrorReportsFiltered] = useState<OfferErrorReport[]>([])
  const [offerErrorSearchText, setOfferErrorSearchText] = useState("")
  const [offerErrorLoading, setOfferErrorLoading] = useState(false)
  const [offerErrorLoadError, setOfferErrorLoadError] = useState<string | null>(null)
  const [selectedOfferError, setSelectedOfferError] = useState<OfferErrorReport | null>(null)
  const [isOfferErrorDetailsOpen, setIsOfferErrorDetailsOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [table, setTable] = useState<any>(null)
  const [searchText, setSearchText] = useState("")
  const [filteredData, setFilteredData] = useState<any[]>([])
  const [isColumnModalOpen, setIsColumnModalOpen] = useState(false)
  const [columnOptions, setColumnOptions] = useState<any[]>([])
  const [isFilterModalOpen, setIsFilterModalOpen] = useState(false)
  const [activeFilters, setActiveFilters] = useState<FilterOption[]>([])
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false)
  const [deleteMode, setDeleteMode] = useState<"days" | "months" | "beforeDate">("days")
  const [deleteDays, setDeleteDays] = useState<number>(30)
  const [deleteMonths, setDeleteMonths] = useState<number>(6)
  const [deleteBeforeDate, setDeleteBeforeDate] = useState<string>("")
  const [deleting, setDeleting] = useState(false)
  const [selectedLog, setSelectedLog] = useState<any>(null)
  const [isLogDetailsOpen, setIsLogDetailsOpen] = useState(false)
  const [selectedLogIds, setSelectedLogIds] = useState<Set<string>>(new Set())
  const [pageSize, setPageSize] = useState<number>(50)
  const [currentPage, setCurrentPage] = useState<number>(1)
  const [pontajSearchText, setPontajSearchText] = useState("")
  const [selectedPontajLog, setSelectedPontajLog] = useState<any>(null)
  const [isPontajDetailsOpen, setIsPontajDetailsOpen] = useState(false)

  // Helpers pentru fallback parsing din detalii
  const extractLucrareId = useCallback((detalii?: string): string | undefined => {
    if (!detalii) return undefined
    const m = /ID:\s*([A-Za-z0-9_-]+)/.exec(detalii)
    return m ? m[1] : undefined
  }, [])
  const extractClientFromDetalii = useCallback((detalii?: string): string | undefined => {
    if (!detalii) return undefined
    const m = /client:\s*([^;]+)/i.exec(detalii)
    return m ? m[1].trim() : undefined
  }, [])

  // Persistența tabelului
  const { loadSettings, saveFilters, saveColumnVisibility, saveSorting, saveSearchText } = useTablePersistence("loguri")
  const emailPersistence = useTablePersistence("loguri-email")
  // The object above is a new one at every render: an effect that depends on it never stops.
  const loadEmailSettings = emailPersistence.loadSettings

  // Detectăm dacă suntem pe un dispozitiv mobil
  const isMobile = useMediaQuery("(max-width: 768px)")

  // Setăm automat vizualizarea cu carduri pe mobil
  useEffect(() => {
    if (isMobile) {
      setActiveTab("carduri")
    } else {
      setActiveTab("tabel")
    }
  }, [isMobile])

  // Încărcăm logurile din Firebase
  useEffect(() => {
    const fetchLogs = async () => {
      try {
        setLoading(true)

        const logsQuery = query(collection(db, "logs"), orderBy("timestamp", "desc"))
        const querySnapshot = await getDocs(logsQuery)

        const logsData: any[] = []
        querySnapshot.forEach((doc) => {
          logsData.push({ id: doc.id, ...doc.data() } as any)
        })

        setLogs(logsData)
        setFilteredData(logsData) // Inițializăm datele filtrate
        setError(null)
      } catch (err) {
        console.error("Eroare la încărcarea logurilor:", err)
        setError("A apărut o eroare la încărcarea logurilor.")
      } finally {
        setLoading(false)
      }
    }

    fetchLogs()
  }, [])

  // Încărcăm emailEvents
  useEffect(() => {
    const fetchEmailEvents = async () => {
      try {
        const q = query(collection(db, "emailEvents"), orderBy("createdAt", "desc"))
        const [qs, times] = await Promise.all([getDocs(q), readMissingEmailTimes().catch(() => null)])
        const recorded: EmailEvent[] = []
        qs.forEach((d) => recorded.push({ id: d.id, ...(d.data() as any) }))
        const events = withEmailTimes(recorded, times || {})
        setEmailTimesMissing(!times)
        setEmailEvents(events)
        setEmailFiltered(events)
      } catch (e) {
        console.error("Eroare la încărcarea emailEvents:", e)
      }
    }
    fetchEmailEvents()
  }, [])

  // Încărcăm logurile CRM activity
  useEffect(() => {
    const fetchCrmActivity = async () => {
      try {
        setCrmLoading(true)
        const [crmSnapshot, usersSnapshot] = await Promise.all([
          getDocs(query(collection(db, "crm_activity_logs"), orderBy("createdAt", "desc"))),
          getDocs(query(collection(db, "users"), orderBy("displayName", "asc"))),
        ])

        const activityRows: CrmActivityDashboard[] = []
        crmSnapshot.forEach((doc) => activityRows.push({ id: doc.id, ...(doc.data() as any) }))

        const userMap: Record<string, string> = {}
        usersSnapshot.forEach((doc) => {
          const data = doc.data() as any
          userMap[doc.id] = data.displayName || data.email || doc.id
        })

        setCrmLogs(activityRows)
        setCrmFiltered(activityRows)
        setCrmUserMap(userMap)
        setCrmLoadError(null)
      } catch (e) {
        console.error("Eroare la încărcarea crm_activity_logs:", e)
        setCrmLoadError("A apărut o eroare la încărcarea logurilor CRM.")
      } finally {
        setCrmLoading(false)
      }
    }
    fetchCrmActivity()
  }, [])

  // Încărcăm raportările de erori trimise din portal ofertă
  useEffect(() => {
    const fetchOfferErrors = async () => {
      try {
        setOfferErrorLoading(true)
        const q = query(collection(db, "eroriTrimise"), orderBy("createdAt", "desc"))
        const qs = await getDocs(q)
        const reports: OfferErrorReport[] = []
        qs.forEach((d) => reports.push({ id: d.id, ...(d.data() as any) }))
        setOfferErrorReports(reports)
        setOfferErrorReportsFiltered(reports)
        setOfferErrorLoadError(null)
      } catch (e) {
        console.error("Eroare la încărcarea eroriTrimise:", e)
        setOfferErrorLoadError("A apărut o eroare la încărcarea raportărilor trimise.")
      } finally {
        setOfferErrorLoading(false)
      }
    }
    fetchOfferErrors()
  }, [])

  // Email filters: build options dynamically
  const emailFilterOptions = useMemo((): FilterOption[] => {
    const types = Array.from(new Set(emailEvents.map((e: any) => e.type))).map((v) => ({ value: v, label: v }))
    const statuses = Array.from(new Set(emailEvents.map((e: any) => e.status))).map((v) => ({ value: v, label: v }))
    return [
      { id: "createdAt", label: "Data creării", type: "dateRange", value: null },
      { id: "type", label: "Tip", type: "multiselect", options: types, value: [] },
      { id: "status", label: "Status", type: "multiselect", options: statuses, value: [] },
    ]
  }, [emailEvents])

  const applyEmailFilters = useCallback((data: EmailEvent[]): EmailEvent[] => {
    if (!emailFilters.length) return data
    return data.filter((item: any) => {
      return emailFilters.every((filter) => {
        if (!filter.value || (Array.isArray(filter.value) && filter.value.length === 0)) return true
        switch (filter.id) {
          case "createdAt":
            if (filter.value.from || filter.value.to) {
              try {
                const d = item.createdAt?.toDate ? item.createdAt.toDate() : (item.createdAt ? new Date(item.createdAt) : null)
                if (!d) return false
                if (filter.value.from) {
                  const from = new Date(filter.value.from)
                  from.setHours(0,0,0,0)
                  if (d < from) return false
                }
                if (filter.value.to) {
                  const to = new Date(filter.value.to)
                  to.setHours(23,59,59,999)
                  if (d > to) return false
                }
                return true
              } catch { return true }
            }
            return true
          case "type":
          case "status":
            if (Array.isArray(filter.value)) {
              return filter.value.includes(item[filter.id as string])
            }
            return true
          default:
            return true
        }
      })
    })
  }, [emailFilters])

  // Load persisted settings for email tab
  useEffect(() => {
    const saved = loadEmailSettings()
    if (saved.activeFilters) setEmailFilters(saved.activeFilters)
    if (saved.searchText) setEmailSearchText(saved.searchText)
  }, [loadEmailSettings])

  // Recompute filtered email events on changes
  useEffect(() => {
    let result = [...emailEvents]
    if (emailFilters.length) result = applyEmailFilters(result)
    if (emailSearchText.trim()) {
      const q = emailSearchText.toLowerCase()
      result = result.filter((ev: any) => {
        let metaStr = ""
        try {
          metaStr = ev.meta != null ? JSON.stringify(ev.meta).toLowerCase() : ""
        } catch {
          metaStr = ""
        }
        const fields = [
          ev.lucrareId,
          ev.clientId,
          (ev.to || []).join(","),
          ev.subject,
          ev.messageId,
          ev.type,
          ev.status,
          ev.error,
          metaStr,
        ]
        return fields.some((f) => (f ? String(f).toLowerCase().includes(q) : false))
      })
    }
    setEmailFiltered(result)
  }, [emailEvents, emailFilters, emailSearchText, applyEmailFilters])

  useEffect(() => {
    let result = [...offerErrorReports]
    const q = offerErrorSearchText.trim().toLowerCase()
    if (q) {
      result = result.filter((item) => {
        const fields = [
          item.lucrareId,
          item.nrLucrare,
          item.client,
          item.action,
          item.pageState,
          item.status,
          item.userMessage,
          item.technicalMessage,
          item.tokenStatus,
          item.tokenPreview,
          item.source,
        ]
        return fields.some((f) => (f ? String(f).toLowerCase().includes(q) : false))
      })
    }
    setOfferErrorReportsFiltered(result)
  }, [offerErrorReports, offerErrorSearchText])

  useEffect(() => {
    let result = [...crmLogs]
    const q = crmSearchText.trim().toLowerCase()

    if (q) {
      result = result.filter((item) => {
        const actorLabel = crmUserMap[item.actorId || ""] || item.actorId || ""
        const payloadText = item.payload ? JSON.stringify(item.payload) : ""
        const fields = [item.type, item.actorId, actorLabel, item.opportunityId, item.visibility, payloadText]
        return fields.some((f) => (f ? String(f).toLowerCase().includes(q) : false))
      })
    }

    setCrmFiltered(result)
  }, [crmLogs, crmSearchText, crmUserMap])

  // Încărcăm setările salvate la inițializare
  useEffect(() => {
    const savedSettings = loadSettings()
    if (savedSettings.activeFilters) {
      setActiveFilters(savedSettings.activeFilters)
    }
    if (savedSettings.searchText) {
      setSearchText(savedSettings.searchText)
    }
  }, [loadSettings])

  // Handler pentru schimbarea search text-ului
  const handleSearchChange = (value: string) => {
    setSearchText(value)
    saveSearchText(value)
  }

  // Define filter options based on log data
  const filterOptions = useMemo((): FilterOption[] => {
    // Extract unique values for multiselect filters
    const tipOptions = Array.from(new Set(logs.map((log) => (log as any).tip))).map((tip) => ({
      value: tip,
      label: tip,
    }))

    const categorieOptions = Array.from(new Set(logs.map((log) => (log as any).categorie))).map((categorie) => ({
      value: categorie,
      label: categorie,
    }))

    const utilizatorOptions = Array.from(new Set(logs.map((log) => (log as any).utilizator))).map((utilizator) => ({
      value: utilizator,
      label: utilizator,
    }))

    const actiuneOptions = Array.from(new Set(logs.map((log) => (log as any).actiune))).map((v) => ({
      value: v,
      label: v,
    }))

    const clientValues = logs.map((log) => (log as any).client || extractClientFromDetalii((log as any).detalii)).filter(Boolean)
    const clientOptions = Array.from(new Set(clientValues as string[])).map((v) => ({ value: v, label: v }))

    const locatieValues = logs.map((log) => (log as any).locatie).filter(Boolean)
    const locatieOptions = Array.from(new Set(locatieValues as string[])).map((v) => ({ value: v, label: v }))

    return [
      {
        id: "timestamp",
        label: "Data și ora",
        type: "dateRange",
        value: null,
      },
      {
        id: "tip",
        label: "Tip",
        type: "multiselect",
        options: tipOptions,
        value: [],
      },
      {
        id: "categorie",
        label: "Categorie",
        type: "multiselect",
        options: categorieOptions,
        value: [],
      },
      {
        id: "utilizator",
        label: "Utilizator",
        type: "multiselect",
        options: utilizatorOptions,
        value: [],
      },
      {
        id: "actiune",
        label: "Acțiune",
        type: "multiselect",
        options: actiuneOptions,
        value: [],
      },
      {
        id: "lucrareId",
        label: "Tichet ID",
        type: "text",
        value: "",
      },
      {
        id: "nrLucrare",
        label: "Număr tichet",
        type: "text",
        value: "",
      },
      {
        id: "client",
        label: "Client",
        type: "multiselect",
        options: clientOptions,
        value: [],
      },
      {
        id: "locatie",
        label: "Locație",
        type: "multiselect",
        options: locatieOptions,
        value: [],
      },
      {
        id: "detaliiContains",
        label: "Detalii conțin",
        type: "text",
        value: "",
      },
      {
        id: "hasLucrare",
        label: "Doar loguri cu tichet",
        type: "checkbox",
        value: false,
      },
    ]
  }, [logs, extractClientFromDetalii])

  // Apply active filters
  const applyFilters = useCallback(
    (data: any[]) => {
      if (!activeFilters.length) return data

      return data.filter((item) => {
        return activeFilters.every((filter) => {
          // If filter has no value, ignore it
          if (!filter.value || (Array.isArray(filter.value) && filter.value.length === 0)) {
            return true
          }

          switch (filter.id) {
            case "timestamp":
              if (filter.value.from || filter.value.to) {
                try {
                  if (!item.timestamp) return false

                  const itemDate = item.timestamp.toDate ? item.timestamp.toDate() : new Date(item.timestamp)

                  if (filter.value.from) {
                    const fromDate = new Date(filter.value.from)
                    fromDate.setHours(0, 0, 0, 0)
                    if (itemDate < fromDate) return false
                  }

                  if (filter.value.to) {
                    const toDate = new Date(filter.value.to)
                    toDate.setHours(23, 59, 59, 999)
                    if (itemDate > toDate) return false
                  }

                  return true
                } catch (error) {
                  console.error("Eroare la parsarea datei:", error)
                  return true
                }
              }
              return true

            case "tip":
            case "categorie":
            case "utilizator":
            case "actiune":
              // For multiselect filters
              if (Array.isArray(filter.value)) {
                return filter.value.includes((item as any)[filter.id as string])
              }
              return true

            case "lucrareId": {
              const val = String(filter.value).toLowerCase()
              const lId = (item as any).lucrareId || extractLucrareId((item as any).detalii)
              return lId ? String(lId).toLowerCase().includes(val) : false
            }

            case "nrLucrare": {
              const val = String(filter.value).toLowerCase()
              const nr = (item as any).nrLucrare
              return nr ? String(nr).toLowerCase().includes(val) : false
            }

            case "client": {
              if (Array.isArray(filter.value)) {
                const client = (item as any).client || extractClientFromDetalii((item as any).detalii)
                return client ? filter.value.includes(String(client)) : false
              }
              return true
            }

            case "locatie": {
              if (Array.isArray(filter.value)) {
                const loc = (item as any).locatie
                return loc ? filter.value.includes(String(loc)) : false
              }
              return true
            }

            case "detaliiContains": {
              const q = String(filter.value).toLowerCase()
              return ((item as any).detalii ? String((item as any).detalii).toLowerCase().includes(q) : false)
            }

            case "hasLucrare": {
              const checked = !!filter.value
              if (!checked) return true
              const lId = (item as any).lucrareId || extractLucrareId((item as any).detalii)
              return !!lId
            }

            default:
              return true
          }
        })
      })
    },
    [activeFilters, extractLucrareId, extractClientFromDetalii],
  )

  // Apply manual filtering based on search text and active filters
  useEffect(() => {
    // Dacă nu avem date, nu facem nimic
    if (!logs || logs.length === 0) {
      setFilteredData([])
      return
    }

    let filtered = logs

    // Apply active filters
    if (activeFilters.length) {
      filtered = applyFilters(filtered)
    }

    // Apply global search
    if (searchText.trim()) {
      const lowercasedFilter = searchText.toLowerCase()
      filtered = filtered.filter((item) => {
        return Object.keys(item).some((key) => {
          const value = item[key]
          if (value === null || value === undefined) return false

          // Handle arrays (if any)
          if (Array.isArray(value)) {
            return value.some((v) => String(v).toLowerCase().includes(lowercasedFilter))
          }

          // Convert to string for search
          return String(value).toLowerCase().includes(lowercasedFilter)
        })
      })
    }

    setFilteredData(filtered)
  }, [searchText, logs, activeFilters]) // Eliminat applyFilters din dependencies

  // Forțăm refiltrarea când datele se încarcă și avem un searchText salvat
  useEffect(() => {
    if (!loading && logs && logs.length > 0 && searchText.trim()) {
      // Trigger o refiltrare pentru a aplica searchText-ul încărcat din localStorage
      const timeoutId = setTimeout(() => {
        // Forțăm o actualizare a filteredData aplicând din nou filtrarea
        let filtered = logs

        if (activeFilters.length) {
          filtered = applyFilters(filtered)
        }

        if (searchText.trim()) {
          const lowercasedFilter = searchText.toLowerCase()
          filtered = filtered.filter((item) => {
            return Object.keys(item).some((key) => {
              const value = item[key]
              if (value === null || value === undefined) return false

              if (Array.isArray(value)) {
                return value.some((v) => String(v).toLowerCase().includes(lowercasedFilter))
              }

              return String(value).toLowerCase().includes(lowercasedFilter)
            })
          })
        }

        setFilteredData(filtered)
      }, 100) // Mic delay pentru a se asigura că toate datele sunt încărcate

      return () => clearTimeout(timeoutId)
    }
  }, [loading, logs, searchText, activeFilters]) // Trigger când loading se termină

  const handleApplyFilters = (filters: FilterOption[]) => {
    // Filter only filters that have values
    const filtersWithValues = filters.filter((filter) => {
      if (filter.type === "dateRange") {
        return filter.value && (filter.value.from || filter.value.to)
      }
      if (Array.isArray(filter.value)) {
        return filter.value.length > 0
      }
      return filter.value
    })

    setActiveFilters(filtersWithValues)
    saveFilters(filtersWithValues) // Salvăm filtrele în localStorage
  }

  const handleResetFilters = () => {
    setActiveFilters([])
    saveFilters([]) // Salvăm lista goală în localStorage
  }

  // Multi-selection handlers
  const toggleLogSelection = (logId: string) => {
    setSelectedLogIds((prev) => {
      const newSet = new Set(prev)
      if (newSet.has(logId)) {
        newSet.delete(logId)
      } else {
        newSet.add(logId)
      }
      return newSet
    })
  }

  const toggleSelectAllOnPage = () => {
    const pageLogIds = paginatedLogs.map((log) => log.id)
    const allSelected = pageLogIds.every((id) => selectedLogIds.has(id))
    
    setSelectedLogIds((prev) => {
      const newSet = new Set(prev)
      if (allSelected) {
        // Deselect all on page
        pageLogIds.forEach((id) => newSet.delete(id))
      } else {
        // Select all on page
        pageLogIds.forEach((id) => newSet.add(id))
      }
      return newSet
    })
  }

  const handleDeleteSelected = async () => {
    if (selectedLogIds.size === 0) return
    
    const confirmMsg = `Sigur doriți să ștergeți ${selectedLogIds.size} log${selectedLogIds.size > 1 ? 'uri' : ''}? Acțiune ireversibilă.`
    if (!confirm(confirmMsg)) return

    try {
      setDeleting(true)
      const idsArray = Array.from(selectedLogIds)
      const deletedCount = await deleteLogsByIds(idsArray)
      
      toast({
        title: "Loguri șterse",
        description: `${deletedCount} loguri au fost șterse cu succes.`,
      })
      
      // Reîncarcă datele
      const logsQuery = query(collection(db, "logs"), orderBy("timestamp", "desc"))
      const querySnapshot = await getDocs(logsQuery)
      const logsData: any[] = []
      querySnapshot.forEach((doc) => {
        logsData.push({ id: doc.id, ...doc.data() } as any)
      })
      setLogs(logsData)
      setSelectedLogIds(new Set())
    } catch (error) {
      console.error("Eroare la ștergerea logurilor:", error)
      toast({
        title: "Eroare",
        description: "Nu s-au putut șterge logurile selectate.",
        variant: "destructive",
      })
    } finally {
      setDeleting(false)
    }
  }

  const getTipColor = (tip: string) => {
    switch (tip.toLowerCase()) {
      case "informație":
        return "bg-blue-100 text-blue-800 hover:bg-blue-200"
      case "avertisment":
        return "bg-yellow-100 text-yellow-800 hover:bg-yellow-200"
      case "eroare":
        return "bg-red-100 text-red-800 hover:bg-red-200"
      default:
        return "bg-gray-100 text-gray-800 hover:bg-gray-200"
    }
  }

  const formatDate = (timestamp: any) => {
    if (!timestamp) return "N/A"

    try {
      const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp)
      const day = date.getDate().toString().padStart(2, "0")
      const month = (date.getMonth() + 1).toString().padStart(2, "0")
      const year = date.getFullYear()
      const hour = date.getHours().toString().padStart(2, "0")
      const minute = date.getMinutes().toString().padStart(2, "0")
      const second = date.getSeconds().toString().padStart(2, "0")
      
      return `${day}.${month}.${year} ${hour}:${minute}:${second}`
    } catch (err) {
      console.error("Eroare la formatarea datei:", err)
      return "N/A"
    }
  }

  const pontajLogs = useMemo(() => logs.filter((l) => String((l as any).categorie || "") === "Pontaj"), [logs])

  const pontajFiltered = useMemo(() => {
    const t = pontajSearchText.trim().toLowerCase()
    if (!t) return pontajLogs
    return pontajLogs.filter((l: any) => {
      const meta = l.metadata != null ? JSON.stringify(l.metadata).toLowerCase() : ""
      return (
        String(l.actiune || "").toLowerCase().includes(t) ||
        String(l.detalii || "").toLowerCase().includes(t) ||
        String(l.utilizator || "").toLowerCase().includes(t) ||
        String(l.utilizatorId || "").toLowerCase().includes(t) ||
        String(l.tip || "").toLowerCase().includes(t) ||
        meta.includes(t)
      )
    })
  }, [pontajLogs, pontajSearchText])

  // Populate column options when table is available
  useEffect(() => {
    if (table) {
      const allColumns = table.getAllColumns()
      const options = allColumns
        .filter((column: any) => column.getCanHide())
        .map((column: any) => ({
          id: column.id,
          label:
            typeof column.columnDef.header === "string"
              ? column.columnDef.header
              : column.id.charAt(0).toUpperCase() + column.id.slice(1),
          isVisible: column.getIsVisible(),
        }))
      setColumnOptions(options)
    }
  }, [table, isColumnModalOpen])

  const handleToggleColumn = (columnId: string) => {
    if (!table) return

    const column = table.getColumn(columnId)
    if (column) {
      column.toggleVisibility(!column.getIsVisible())

      // Update options state to reflect changes
      setColumnOptions((prev) =>
        prev.map((option) => (option.id === columnId ? { ...option, isVisible: !option.isVisible } : option)),
      )
    }
  }

  const handleSelectAllColumns = () => {
    if (!table) return

    table.getAllColumns().forEach((column: any) => {
      if (column.getCanHide()) {
        column.toggleVisibility(true)
      }
    })

    // Update all options to visible
    setColumnOptions((prev) => prev.map((option) => ({ ...option, isVisible: true })))
  }

  const handleDeselectAllColumns = () => {
    if (!table) return

    table.getAllColumns().forEach((column: any) => {
      if (column.getCanHide() && column.id !== "actions") {
        column.toggleVisibility(false)
      }
    })

    // Update all options except actions to not visible
    setColumnOptions((prev) =>
      prev.map((option) => ({
        ...option,
        isVisible: option.id === "actions" ? true : false,
      })),
    )
  }

  // Pagination logic
  const paginatedLogs = useMemo(() => {
    const startIndex = (currentPage - 1) * pageSize
    const endIndex = startIndex + pageSize
    return filteredData.slice(startIndex, endIndex)
  }, [filteredData, currentPage, pageSize])

  const totalPages = useMemo(() => {
    return Math.ceil(filteredData.length / pageSize)
  }, [filteredData.length, pageSize])

  // Reset to page 1 when filters/search changes
  useEffect(() => {
    setCurrentPage(1)
  }, [searchText, activeFilters])

  // Definim coloanele pentru DataTable
  const columns = [
    {
      id: "select",
      header: () => (
        <div className="flex items-center justify-center">
          <Button
            variant="ghost"
            size="sm"
            onClick={(e) => {
              e.stopPropagation()
              toggleSelectAllOnPage()
            }}
            className="h-8 w-8 p-0"
          >
            {paginatedLogs.length > 0 && paginatedLogs.every((log) => selectedLogIds.has(log.id)) ? (
              <CheckSquare className="h-4 w-4" />
            ) : (
              <Square className="h-4 w-4" />
            )}
          </Button>
        </div>
      ),
      cell: ({ row }: any) => (
        <div className="flex items-center justify-center">
          <Button
            variant="ghost"
            size="sm"
            onClick={(e) => {
              e.stopPropagation()
              toggleLogSelection(row.original.id)
            }}
            className="h-8 w-8 p-0"
          >
            {selectedLogIds.has(row.original.id) ? (
              <CheckSquare className="h-4 w-4" />
            ) : (
              <Square className="h-4 w-4" />
            )}
          </Button>
        </div>
      ),
      enableSorting: false,
      enableHiding: false,
    },
    {
      accessorKey: "timestamp",
      header: "Timestamp",
      enableFiltering: true,
      cell: ({ row }: any) => <span className="font-mono text-sm">{formatDate(row.original.timestamp)}</span>,
    },
    {
      accessorKey: "tichet",
      header: "Tichet",
      enableFiltering: true,
      cell: ({ row }: any) => {
        const lId = row.original.lucrareId || undefined
        const nr = row.original.nrLucrare
        if (lId && nr) {
          return <a className="text-blue-600 hover:underline font-mono" href={`/dashboard/lucrari/${lId}`}>{nr}</a>
        }
        return <span className="text-muted-foreground">—</span>
      },
    },
    {
      accessorKey: "utilizator",
      header: "Utilizator",
      enableFiltering: true,
    },
    {
      accessorKey: "actiune",
      header: "Acțiune",
      enableFiltering: true,
    },
    {
      accessorKey: "detalii",
      header: "Detalii",
      enableFiltering: true,
      cell: ({ row }: any) => <div className="max-w-[300px] break-words"><LogText text={row.original.detalii} /></div>,
    },
    {
      accessorKey: "tip",
      header: "Tip",
      enableFiltering: true,
      cell: ({ row }: any) => <Badge className={getTipColor(row.original.tip)}>{row.original.tip}</Badge>,
    },
    {
      accessorKey: "categorie",
      header: "Categorie",
      enableFiltering: true,
    },
    {
      accessorKey: "client",
      header: "Client",
      enableFiltering: true,
      cell: ({ row }: any) => {
        const val = row.original.client
        if (val) return <span>{val}</span>
        const m = /client:\s*([^;]+)/i.exec(row.original.detalii || "")
        return <span>{m ? m[1].trim() : "—"}</span>
      },
    },
    {
      accessorKey: "locatie",
      header: "Locație",
      enableFiltering: true,
    },
  ]

  return (
    <DashboardShell>
      <DashboardHeader
        heading="Loguri Sistem"
        text="Monitorizați activitatea utilizatorilor și evenimentele sistemului"
      />

      <div className="space-y-4">
        <Tabs value={activeMainTab} onValueChange={setActiveMainTab}>
          <TabsList>
            <TabsTrigger value="sistem">Loguri sistem</TabsTrigger>
            <TabsTrigger value="crm">CRM</TabsTrigger>
            <TabsTrigger value="emailuri">Emailuri</TabsTrigger>
            <TabsTrigger value="pontaj">Pontaj</TabsTrigger>
            <TabsTrigger value="erori-trimise">Erori trimise</TabsTrigger>
          </TabsList>
          <TabsContent value="sistem">
        <div className="flex flex-col sm:flex-row sm:justify-between gap-4">
          <div className="flex items-center space-x-2">
            <Tabs value={activeTab} onValueChange={setActiveTab} className="w-[200px]">
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="tabel">Tabel</TabsTrigger>
                <TabsTrigger value="carduri">Carduri</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </div>

        {/* Adăugăm câmpul de căutare universal și butoanele de filtrare și selecție coloane */}
        <div className="flex flex-col sm:flex-row gap-2">
          <UniversalSearch onSearch={handleSearchChange} initialValue={searchText} className="flex-1" />
          <div className="flex gap-2">
            <FilterButton onClick={() => setIsFilterModalOpen(true)} activeFilters={activeFilters.length} />
            <ColumnSelectionButton
              onClick={() => setIsColumnModalOpen(true)}
              hiddenColumnsCount={columnOptions.filter((col) => !col.isVisible).length}
            />
            <Button variant="destructive" onClick={() => setIsDeleteDialogOpen(true)}>
              <Trash2 className="h-4 w-4 mr-2" />
              Șterge loguri
            </Button>
          </div>
        </div>

        {/* Selection actions and page size */}
        {selectedLogIds.size > 0 && (
          <div className="flex items-center justify-between bg-blue-50 border border-blue-200 rounded-md p-3">
            <span className="text-sm font-medium text-blue-900">
              {selectedLogIds.size} log{selectedLogIds.size > 1 ? 'uri' : ''} selectat{selectedLogIds.size > 1 ? 'e' : ''}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSelectedLogIds(new Set())}
              >
                Deselectează tot
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={handleDeleteSelected}
                disabled={deleting}
              >
                <Trash2 className="h-4 w-4 mr-2" />
                {deleting ? "Se șterge..." : "Șterge selectate"}
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Afișare:</span>
            <Select value={String(pageSize)} onValueChange={(val) => { setPageSize(Number(val)); setCurrentPage(1); }}>
              <SelectTrigger className="w-[100px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="10">10</SelectItem>
                <SelectItem value="25">25</SelectItem>
                <SelectItem value="50">50</SelectItem>
                <SelectItem value="100">100</SelectItem>
                <SelectItem value="200">200</SelectItem>
                <SelectItem value="500">500</SelectItem>
              </SelectContent>
            </Select>
            <span className="text-sm text-muted-foreground">per pagină ({filteredData.length} total)</span>
          </div>
          {totalPages > 1 && (
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCurrentPage(1)}
                disabled={currentPage === 1}
                className="h-8"
              >
                Prima
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="h-8"
              >
                ‹
              </Button>
              {(() => {
                const maxButtons = 5
                let start = Math.max(1, currentPage - Math.floor(maxButtons / 2))
                let end = Math.min(totalPages, start + maxButtons - 1)
                if (end - start + 1 < maxButtons) {
                  start = Math.max(1, end - maxButtons + 1)
                }
                const pages = []
                for (let i = start; i <= end; i++) {
                  pages.push(
                    <Button
                      key={i}
                      variant={currentPage === i ? "default" : "outline"}
                      size="sm"
                      onClick={() => setCurrentPage(i)}
                      className="h-8 w-8 p-0"
                    >
                      {i}
                    </Button>
                  )
                }
                return pages
              })()}
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="h-8"
              >
                ›
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCurrentPage(totalPages)}
                disabled={currentPage === totalPages}
                className="h-8"
              >
                Ultima
              </Button>
            </div>
          )}
        </div>

        {/* Modal de filtrare */}
        <FilterModal
          isOpen={isFilterModalOpen}
          onClose={() => setIsFilterModalOpen(false)}
          title="Filtrare loguri"
          filterOptions={filterOptions}
          onApplyFilters={handleApplyFilters}
          onResetFilters={handleResetFilters}
        />

        {/* Dialog ștergere loguri */}
        <Dialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Ștergere loguri</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Atenție: acțiune ireversibilă. Se vor șterge definitiv logurile mai vechi decât perioada aleasă.
              </p>
              <div className="space-y-2">
                <Label>Mod</Label>
                <div className="grid grid-cols-3 gap-2">
                  <Button variant={deleteMode === "days" ? "default" : "outline"} onClick={() => setDeleteMode("days")}>
                    Zile
                  </Button>
                  <Button variant={deleteMode === "months" ? "default" : "outline"} onClick={() => setDeleteMode("months")}>
                    Luni
                  </Button>
                  <Button variant={deleteMode === "beforeDate" ? "default" : "outline"} onClick={() => setDeleteMode("beforeDate")}>
                    Până la dată
                  </Button>
                </div>
              </div>
              {deleteMode === "days" && (
                <div className="space-y-2">
                  <Label>Șterge logurile mai vechi de (zile)</Label>
                  <Input type="number" min={1} value={deleteDays} onChange={(e) => setDeleteDays(Number(e.target.value || 0))} />
                </div>
              )}
              {deleteMode === "months" && (
                <div className="space-y-2">
                  <Label>Șterge logurile mai vechi de (luni)</Label>
                  <Input type="number" min={1} value={deleteMonths} onChange={(e) => setDeleteMonths(Number(e.target.value || 0))} />
                </div>
              )}
              {deleteMode === "beforeDate" && (
                <div className="space-y-2">
                  <Label>Șterge logurile cu data anterioară lui</Label>
                  <Input type="date" value={deleteBeforeDate} onChange={(e) => setDeleteBeforeDate(e.target.value)} />
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setIsDeleteDialogOpen(false)} disabled={deleting}>
                Anulează
              </Button>
              <Button
                variant="destructive"
                disabled={deleting || (deleteMode === "beforeDate" && !deleteBeforeDate)}
                onClick={async () => {
                  try {
                    setDeleting(true)
                    // calculează cutoff
                    let cutoff = new Date()
                    if (deleteMode === "days") {
                      const d = new Date()
                      d.setDate(d.getDate() - Math.max(1, deleteDays))
                      cutoff = d
                    } else if (deleteMode === "months") {
                      const d = new Date()
                      d.setMonth(d.getMonth() - Math.max(1, deleteMonths))
                      cutoff = d
                    } else if (deleteMode === "beforeDate") {
                      cutoff = new Date(deleteBeforeDate)
                      cutoff.setHours(23,59,59,999)
                    }
                    const deleted = await deleteLogsBefore(cutoff)
                    toast({ title: "Șters", description: `Au fost șterse ${deleted} loguri.` })
                    setIsDeleteDialogOpen(false)
                    // reîncarcă datele
                    const logsQuery = query(collection(db, "logs"), orderBy("timestamp", "desc"))
                    const querySnapshot = await getDocs(logsQuery)
                    const logsData: any[] = []
                    querySnapshot.forEach((doc) => logsData.push({ id: doc.id, ...doc.data() } as any))
                    setLogs(logsData)
                    setFilteredData(logsData)
                  } catch (e) {
                    console.error(e)
                    toast({ title: "Eroare", description: "Nu s-au putut șterge logurile.", variant: "destructive" })
                  } finally {
                    setDeleting(false)
                  }
                }}
              >
                {deleting ? "Se șterge..." : "Șterge"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Modal de selecție coloane */}
        <ColumnSelectionModal
          isOpen={isColumnModalOpen}
          onClose={() => setIsColumnModalOpen(false)}
          title="Vizibilitate coloane"
          columns={columnOptions}
          onToggleColumn={handleToggleColumn}
          onSelectAll={handleSelectAllColumns}
          onDeselectAll={handleDeselectAllColumns}
        />

        {loading ? (
          <div className="flex justify-center items-center py-12">
            <Loader2 className="h-8 w-8 animate-spin text-blue-600" />
            <span className="ml-2 text-gray-600">Se încarcă logurile...</span>
          </div>
        ) : error ? (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : activeTab === "tabel" ? (
          <DataTable
            columns={columns}
            data={paginatedLogs}
            defaultSort={{ id: "timestamp", desc: true }}
            table={table}
            setTable={setTable}
            showFilters={false}
            persistenceKey="loguri"
            onRowClick={(row: any) => {
              setSelectedLog(row.original)
              setIsLogDetailsOpen(true)
            }}
          />
        ) : (
          <div className="grid gap-4 px-4 sm:px-0 sm:grid-cols-2 lg:grid-cols-3 w-full overflow-auto">
            {paginatedLogs.map((log) => (
              <Card 
                key={log.id} 
                className={`cursor-pointer hover:shadow-md transition-shadow relative ${selectedLogIds.has(log.id) ? 'ring-2 ring-blue-500' : ''}`}
                onClick={() => {
                  setSelectedLog(log)
                  setIsLogDetailsOpen(true)
                }}
              >
                <CardContent className="p-4">
                  <div className="absolute top-2 left-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleLogSelection(log.id)
                      }}
                      className="h-6 w-6 p-0"
                    >
                      {selectedLogIds.has(log.id) ? (
                        <CheckSquare className="h-4 w-4 text-blue-600" />
                      ) : (
                        <Square className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                  <div className="flex justify-between items-start mb-3">
                    <div>
                      <p className="font-mono text-sm text-muted-foreground">{formatDate(log.timestamp)}</p>
                    </div>
                    <Badge className={getTipColor(log.tip)}>{log.tip}</Badge>
                  </div>

                  <div className="space-y-3">
                    <div>
                      <h3 className="font-medium">{log.actiune}</h3>
                      <p className="text-sm mt-1 text-muted-foreground line-clamp-2" title={log.detalii}>
                        <LogText text={log.detalii} />
                      </p>
                    </div>

                    <div className="pt-2 border-t space-y-2">
                      <div className="flex justify-between">
                        <span className="text-sm font-medium text-muted-foreground">Utilizator:</span>
                        <span className="text-sm">{log.utilizator}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-sm font-medium text-muted-foreground">Categorie:</span>
                        <span className="text-sm">{log.categorie}</span>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
            {paginatedLogs.length === 0 && (
              <div className="col-span-full text-center py-10">
                <p className="text-muted-foreground">Nu există loguri care să corespundă criteriilor de căutare.</p>
              </div>
            )}
          </div>
        )}

          </TabsContent>

          <TabsContent value="crm">
            <div className="space-y-3">
              <UniversalSearch onSearch={setCrmSearchText} initialValue={crmSearchText} className="flex-1" />

              {crmLoading ? (
                <div className="flex items-center gap-2 py-8">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span>Se încarcă logurile CRM...</span>
                </div>
              ) : crmLoadError ? (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{crmLoadError}</AlertDescription>
                </Alert>
              ) : crmFiltered.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nu există loguri CRM.</p>
              ) : (
                <div className="grid gap-3 px-4 sm:px-0 sm:grid-cols-2 lg:grid-cols-3">
                  {crmFiltered.map((item) => (
                    <Card
                      key={item.id}
                      className="cursor-pointer hover:bg-muted/40"
                      onClick={() => {
                        setSelectedCrmLog(item)
                        setIsCrmDetailsOpen(true)
                      }}
                    >
                      <CardContent className="p-4 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <Badge variant="outline">{item.type || "-"}</Badge>
                          <span className="text-xs text-muted-foreground">{formatDate(item.createdAt)}</span>
                        </div>
                        <div className="grid grid-cols-1 gap-1 text-sm">
                          <div>
                            Actor: <span className="font-medium">{crmUserMap[item.actorId || ""] || item.actorId || "-"}</span>
                          </div>
                          <div>
                            Oportunitate: <span className="font-mono text-xs">{item.opportunityId || "-"}</span>
                          </div>
                          <div>
                            Vizibilitate: <span>{item.visibility || "-"}</span>
                          </div>
                          <div className="text-muted-foreground line-clamp-2">
                            {item.payload ? JSON.stringify(item.payload) : "Fără payload"}
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </div>

            <Dialog
              open={isCrmDetailsOpen}
              onOpenChange={(open) => {
                setIsCrmDetailsOpen(open)
                if (!open) setSelectedCrmLog(null)
              }}
            >
              <DialogContent className="max-w-2xl">
                <DialogHeader>
                  <DialogTitle>Detalii log CRM</DialogTitle>
                </DialogHeader>
                {selectedCrmLog ? (
                  <div className="space-y-3 text-sm">
                    <div className="flex flex-wrap gap-2">
                      <Badge variant="outline">{selectedCrmLog.type || "-"}</Badge>
                      <Badge variant="outline">{selectedCrmLog.visibility || "-"}</Badge>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <span className="text-muted-foreground">Actor:</span>{" "}
                        <span>{crmUserMap[selectedCrmLog.actorId || ""] || selectedCrmLog.actorId || "-"}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Data:</span> {formatDate(selectedCrmLog.createdAt)}
                      </div>
                      <div className="sm:col-span-2">
                        <span className="text-muted-foreground">Oportunitate:</span>{" "}
                        <span className="font-mono text-xs">{selectedCrmLog.opportunityId || "-"}</span>
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground mb-1">Payload</div>
                      <pre className="max-h-[300px] overflow-auto rounded bg-muted p-3 text-xs">
{JSON.stringify(selectedCrmLog.payload || {}, null, 2)}
                      </pre>
                    </div>
                  </div>
                ) : null}
                <DialogFooter>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setIsCrmDetailsOpen(false)
                      setSelectedCrmLog(null)
                    }}
                  >
                    Închide
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </TabsContent>

          <TabsContent value="emailuri">
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row gap-2 items-start sm:items-center justify-between">
                <UniversalSearch onSearch={(v) => { setEmailSearchText(v); emailPersistence.saveSearchText(v) }} initialValue={emailSearchText} className="flex-1" />
                <div className="flex gap-2">
                  <FilterButton onClick={() => setIsEmailFilterModalOpen(true)} activeFilters={emailFilters.length} />
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button variant="outline" size="icon" aria-label="Explicație status email">
                          <Info className="h-4 w-4" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="bottom" className="max-w-[360px]">
                        <div className="space-y-2 text-sm">
                          <div className="font-medium">Ce înseamnă statusurile</div>
                          <div><span className="font-mono">queued</span>: email în coadă / înainte de trimitere</div>
                          <div><span className="font-mono">sent</span>: acceptat de serverul SMTP (nu garantează livrarea)</div>
                          <div><span className="font-mono">failed</span>: a eșuat trimiterea (eroare SMTP/validare)</div>
                          <div><span className="font-mono">skipped</span>: nu existau destinatari validați</div>
                          <div className="text-muted-foreground">
                            Notă: livrare/bounce sunt evenimente ulterioare și pot lipsi fără un provider cu webhook.
                          </div>
                        </div>
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </div>
              </div>
              <FilterModal
                isOpen={isEmailFilterModalOpen}
                onClose={() => setIsEmailFilterModalOpen(false)}
                title="Filtrare emailuri"
                filterOptions={emailFilterOptions}
                onApplyFilters={(filters) => { setEmailFilters(filters); emailPersistence.saveFilters(filters) }}
                onResetFilters={() => { setEmailFilters([]); emailPersistence.saveFilters([]) }}
              />
              {emailTimesMissing && (
                <p className="px-4 text-sm text-amber-800 sm:px-0">
                  Data unor e-mailuri nu a putut fi citită, iar ordinea lor poate fi greșită. Reîncarcă pagina.
                </p>
              )}
              {emailFiltered.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nu există evenimente de email.</p>
              ) : (
                <div className="grid gap-3 px-4 sm:px-0 sm:grid-cols-2 lg:grid-cols-3">
                  {emailFiltered.map((ev) => (
                    <Card
                      key={ev.id}
                      className="cursor-pointer hover:bg-muted/40"
                      onClick={() => {
                        setSelectedEmailEvent(ev)
                        setIsEmailDetailsOpen(true)
                      }}
                    >
                      <CardContent className="p-4 space-y-2">
                        <div className="flex items-center justify-between">
                          <Badge variant="outline">{ev.type}</Badge>
                          <span className="text-xs text-muted-foreground">{(ev as any)?.createdAt?.toDate ? (ev as any).createdAt.toDate().toLocaleString('ro-RO') : '-'}</span>
                        </div>
                        <div className="grid grid-cols-1 gap-1 text-sm">
                          {ev.lucrareId && <div>Tichet: <span className="font-mono">{ev.lucrareId}</span></div>}
                          {ev.clientId && <div>ClientID: <span className="font-mono text-xs">{ev.clientId}</span></div>}
                          {Array.isArray(ev.to) && ev.to.length > 0 && <div>Către: <span className="truncate inline-block max-w-full align-top">{ev.to.join(', ')}</span></div>}
                          {Array.isArray((ev as any).cc) && (ev as any).cc.length > 0 && <div>CC: <span className="truncate inline-block max-w-full align-top">{(ev as any).cc.join(', ')}</span></div>}
                          {Array.isArray((ev as any).bcc) && (ev as any).bcc.length > 0 && <div>BCC: <span className="truncate inline-block max-w-full align-top">{(ev as any).bcc.join(', ')}</span></div>}
                          {ev.subject && <div>Subiect: <span className="truncate inline-block max-w-full align-top">{ev.subject}</span></div>}
                          <div className="flex items-center gap-2">
                            <span>Status:</span>
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Badge variant="outline" className="ml-1 cursor-help">{ev.status}</Badge>
                                </TooltipTrigger>
                                <TooltipContent side="top" className="max-w-[320px]">
                                  <div className="text-sm">
                                    {ev.status === "sent"
                                      ? "Acceptat de serverul SMTP. Livrarea/bounce pot apărea ulterior (dacă există webhook/provider)."
                                      : ev.status === "queued"
                                        ? "Email în coadă / înainte de trimitere."
                                        : ev.status === "failed"
                                          ? "Trimiterea a eșuat (vezi câmpul Eroare / Meta)."
                                          : ev.status === "skipped"
                                            ? "S-a sărit trimiterea (nu existau destinatari validați)."
                                            : "Status email."}
                                  </div>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          </div>
                          {(ev as any).provider && <div>Provider: <span className="font-mono text-xs">{(ev as any).provider}</span></div>}
                          {ev.messageId && <div>MsgID: <span className="font-mono text-xs">{ev.messageId}</span></div>}
                          {ev.error && <div>Eroare: <span className="text-xs text-red-600 line-clamp-2">{String(ev.error)}</span></div>}
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </div>

            <Dialog open={isEmailDetailsOpen} onOpenChange={(open) => { setIsEmailDetailsOpen(open); if (!open) setSelectedEmailEvent(null) }}>
              <DialogContent className="max-w-2xl">
                <DialogHeader>
                  <DialogTitle>Detalii email</DialogTitle>
                </DialogHeader>
                {selectedEmailEvent ? (
                  <div className="space-y-3 text-sm">
                    <div className="flex flex-wrap gap-2">
                      <Badge variant="outline">{selectedEmailEvent.type}</Badge>
                      <Badge variant="outline">{selectedEmailEvent.status}</Badge>
                      {(selectedEmailEvent as any).provider && <Badge variant="outline">{(selectedEmailEvent as any).provider}</Badge>}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div><span className="text-muted-foreground">Tichet:</span> <span className="font-mono">{selectedEmailEvent.lucrareId || "-"}</span></div>
                      <div><span className="text-muted-foreground">ClientID:</span> <span className="font-mono">{selectedEmailEvent.clientId || "-"}</span></div>
                      <div className="sm:col-span-2"><span className="text-muted-foreground">Către:</span> {(selectedEmailEvent.to || []).join(", ") || "-"}</div>
                      <div className="sm:col-span-2"><span className="text-muted-foreground">CC:</span> {((selectedEmailEvent as any).cc || []).join(", ") || "-"}</div>
                      <div className="sm:col-span-2"><span className="text-muted-foreground">BCC:</span> {((selectedEmailEvent as any).bcc || []).join(", ") || "-"}</div>
                      <div className="sm:col-span-2"><span className="text-muted-foreground">Subiect:</span> {selectedEmailEvent.subject || "-"}</div>
                      <div className="sm:col-span-2"><span className="text-muted-foreground">MessageId:</span> <span className="font-mono text-xs">{selectedEmailEvent.messageId || "-"}</span></div>
                      <div className="sm:col-span-2"><span className="text-muted-foreground">Creat:</span> {(selectedEmailEvent as any)?.createdAt?.toDate ? (selectedEmailEvent as any).createdAt.toDate().toLocaleString("ro-RO") : "-"}</div>
                    </div>
                    {selectedEmailEvent.error ? (
                      <div className="rounded border bg-red-50 p-3 text-red-700 whitespace-pre-wrap">
                        {String(selectedEmailEvent.error)}
                      </div>
                    ) : null}
                    {(() => {
                      const m = (selectedEmailEvent as any).meta as Record<string, unknown> | undefined
                      if (!m || typeof m !== "object") return null
                      const imap = m.imapSentCopy as Record<string, unknown> | undefined
                      const diag = m.emailDiagnostics as Record<string, unknown> | undefined
                      const smtp = diag?.smtp as Record<string, unknown> | undefined
                      const hasSummary =
                        m.smtpTransportSource ||
                        m.failureStage ||
                        (imap && typeof imap === "object") ||
                        (diag && typeof diag === "object")
                      if (!hasSummary) return null
                      return (
                        <div className="rounded border border-amber-200 bg-amber-50/80 p-3 text-sm space-y-1">
                          <div className="font-medium text-amber-900">Rezumat diagnostic</div>
                          {m.smtpTransportSource != null ? (
                            <div>
                              <span className="text-muted-foreground">Transport SMTP:</span>{" "}
                              <span className="font-mono text-xs">{String(m.smtpTransportSource)}</span>
                            </div>
                          ) : null}
                          {m.failureStage != null ? (
                            <div>
                              <span className="text-muted-foreground">Etapă eșec:</span>{" "}
                              <span className="font-mono text-xs">{String(m.failureStage)}</span>
                            </div>
                          ) : null}
                          {imap && typeof imap === "object" ? (
                            <div className="space-y-0.5">
                              <div className="text-muted-foreground">Copie Sent (IMAP)</div>
                              <div className="font-mono text-xs pl-2">
                                ok={String(imap.ok)} {imap.stage != null ? `stage=${String(imap.stage)}` : ""}
                                {imap.error != null ? (
                                  <span className="block text-red-700 mt-1 whitespace-pre-wrap">
                                    {String(imap.error)}
                                  </span>
                                ) : null}
                                {imap.host != null ? (
                                  <span className="block text-muted-foreground">
                                    {String(imap.host)}:{String(imap.port ?? "")} / {String(imap.mailbox ?? "")}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          ) : null}
                          {diag && typeof diag === "object" ? (
                            <div className="space-y-0.5">
                              <div className="text-muted-foreground">Detalii SMTP / eroare</div>
                              {diag.summary != null ? (
                                <div className="text-xs whitespace-pre-wrap">{String(diag.summary)}</div>
                              ) : null}
                              {smtp && typeof smtp === "object" ? (
                                <div className="font-mono text-[11px] text-muted-foreground pl-2">
                                  {smtp.code != null ? `code=${String(smtp.code)} ` : ""}
                                  {smtp.command != null ? `command=${String(smtp.command)} ` : ""}
                                  {smtp.responseCode != null ? `responseCode=${String(smtp.responseCode)}` : ""}
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      )
                    })()}
                    {(selectedEmailEvent as any).meta ? (
                      <div>
                        <div className="text-muted-foreground mb-1">Meta (complet)</div>
                        <pre className="max-h-[min(520px,70vh)] overflow-auto rounded bg-muted p-3 text-xs">
{JSON.stringify((selectedEmailEvent as any).meta, null, 2)}
                        </pre>
                      </div>
                    ) : null}
                  </div>
                ) : null}
                <DialogFooter>
                  <Button variant="outline" onClick={() => { setIsEmailDetailsOpen(false); setSelectedEmailEvent(null) }}>Închide</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </TabsContent>

          <TabsContent value="pontaj">
            <div className="space-y-3">
              <Alert>
                <Info className="h-4 w-4" />
                <AlertDescription>
                  Evenimente la Play, Stop și sincronizare condică (inclusiv motivele când ziua nu se actualizează). Căutare
                  după nume, UID, ID sesiune sau text din detalii / metadate.
                </AlertDescription>
              </Alert>
              <UniversalSearch onSearch={setPontajSearchText} initialValue={pontajSearchText} className="flex-1" />
              {loading ? (
                <div className="flex items-center gap-2 py-8">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span>Se încarcă logurile…</span>
                </div>
              ) : pontajFiltered.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {pontajLogs.length === 0
                    ? "Nu există încă înregistrări de pontaj (apar după ce utilizatorii folosesc kiosk-ul)."
                    : "Nicio înregistrare nu corespunde căutării."}
                </p>
              ) : (
                <div className="grid gap-3 px-4 sm:px-0 sm:grid-cols-2 lg:grid-cols-3">
                  {pontajFiltered.map((item: any) => (
                    <Card key={item.id} className="overflow-hidden">
                      <CardContent className="p-4 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <Badge className={getTipColor(item.tip || "")}>{item.tip || "—"}</Badge>
                          <span className="text-xs text-muted-foreground whitespace-nowrap">{formatDate(item.timestamp)}</span>
                        </div>
                        <div className="text-sm font-semibold">{item.actiune || "—"}</div>
                        <p className="text-xs text-muted-foreground line-clamp-3" title={item.detalii}>
                          {item.detalii || "—"}
                        </p>
                        <div className="text-xs text-muted-foreground">
                          Utilizator: <span className="text-foreground">{item.utilizator || item.utilizatorId || "—"}</span>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          className="w-full mt-1"
                          onClick={() => {
                            setSelectedPontajLog(item)
                            setIsPontajDetailsOpen(true)
                          }}
                        >
                          Detalii
                        </Button>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
              <LogDetailsDialog
                log={selectedPontajLog}
                isOpen={isPontajDetailsOpen}
                onClose={() => {
                  setIsPontajDetailsOpen(false)
                  setSelectedPontajLog(null)
                }}
              />
            </div>
          </TabsContent>

          <TabsContent value="erori-trimise">
            <div className="space-y-3">
              <UniversalSearch
                onSearch={setOfferErrorSearchText}
                initialValue={offerErrorSearchText}
                className="flex-1"
              />

              {offerErrorLoading ? (
                <div className="flex items-center gap-2 py-8">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span>Se încarcă raportările trimise...</span>
                </div>
              ) : offerErrorLoadError ? (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{offerErrorLoadError}</AlertDescription>
                </Alert>
              ) : offerErrorReportsFiltered.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nu există raportări de erori trimise.</p>
              ) : (
                <div className="grid gap-3 px-4 sm:px-0 sm:grid-cols-2 lg:grid-cols-3">
                  {offerErrorReportsFiltered.map((rep) => (
                    <Card
                      key={rep.id}
                      className="cursor-pointer hover:bg-muted/40"
                      onClick={() => {
                        setSelectedOfferError(rep)
                        setIsOfferErrorDetailsOpen(true)
                      }}
                    >
                      <CardContent className="p-4 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <Badge variant="outline">{rep.status || "nou"}</Badge>
                          <span className="text-xs text-muted-foreground">
                            {rep.createdAt ? formatDate(rep.createdAt) : "-"}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 gap-1 text-sm">
                          <div>
                            Tichet:{" "}
                            {rep.lucrareId ? (
                              <a
                                className="text-blue-600 hover:underline font-mono"
                                href={`/dashboard/lucrari/${rep.lucrareId}`}
                                onClick={(e) => e.stopPropagation()}
                              >
                                {rep.nrLucrare || rep.lucrareId}
                              </a>
                            ) : (
                              <span className="text-muted-foreground">-</span>
                            )}
                          </div>
                          {rep.client && (
                            <div>
                              Client: <span className="truncate inline-block max-w-full align-top">{rep.client}</span>
                            </div>
                          )}
                          <div>
                            Stare pagină: <span>{rep.pageState || "-"}</span>
                          </div>
                          <div>
                            Acțiune: <span>{rep.action || "-"}</span>
                          </div>
                          <div>
                            Token: <span>{rep.tokenStatus || "-"}</span>
                          </div>
                          {rep.userMessage && (
                            <div>
                              Mesaj:{" "}
                              <span className="text-muted-foreground line-clamp-2">
                                {rep.userMessage}
                              </span>
                            </div>
                          )}
                          {rep.technicalMessage && (
                            <div>
                              Tech:{" "}
                              <span className="text-muted-foreground line-clamp-2">
                                {rep.technicalMessage}
                              </span>
                            </div>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </div>

            <Dialog
              open={isOfferErrorDetailsOpen}
              onOpenChange={(open) => {
                setIsOfferErrorDetailsOpen(open)
                if (!open) setSelectedOfferError(null)
              }}
            >
              <DialogContent className="max-w-2xl">
                <DialogHeader>
                  <DialogTitle>Detalii raport eroare ofertă</DialogTitle>
                </DialogHeader>
                {selectedOfferError ? (
                  <div className="space-y-3 text-sm">
                    <div className="flex flex-wrap gap-2">
                      <Badge variant="outline">{selectedOfferError.status || "nou"}</Badge>
                      <Badge variant="outline">{selectedOfferError.pageState || "-"}</Badge>
                      <Badge variant="outline">{selectedOfferError.tokenStatus || "-"}</Badge>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <span className="text-muted-foreground">Tichet:</span>{" "}
                        <span className="font-mono">{selectedOfferError.lucrareId || "-"}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Număr:</span>{" "}
                        <span>{selectedOfferError.nrLucrare || "-"}</span>
                      </div>
                      <div className="sm:col-span-2">
                        <span className="text-muted-foreground">Client:</span> {selectedOfferError.client || "-"}
                      </div>
                      <div className="sm:col-span-2">
                        <span className="text-muted-foreground">Mesaj utilizator:</span>{" "}
                        {selectedOfferError.userMessage || "-"}
                      </div>
                      <div className="sm:col-span-2">
                        <span className="text-muted-foreground">Mesaj tehnic:</span>{" "}
                        {selectedOfferError.technicalMessage || "-"}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground mb-1">Payload complet</div>
                      <pre className="max-h-[300px] overflow-auto rounded bg-muted p-3 text-xs">
{JSON.stringify(selectedOfferError, null, 2)}
                      </pre>
                    </div>
                  </div>
                ) : null}
                <DialogFooter>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setIsOfferErrorDetailsOpen(false)
                      setSelectedOfferError(null)
                    }}
                  >
                    Închide
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </TabsContent>
        </Tabs>
      </div>

      {/* Log Details Dialog */}
      <LogDetailsDialog 
        log={selectedLog}
        isOpen={isLogDetailsOpen}
        onClose={() => {
          setIsLogDetailsOpen(false)
          setSelectedLog(null)
        }}
      />
    </DashboardShell>
  )
}
