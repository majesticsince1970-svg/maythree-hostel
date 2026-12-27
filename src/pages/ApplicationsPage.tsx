import { useState, useMemo, useEffect } from 'react'
import { useDemoData } from '@/contexts/DemoDataContext'
import { useAction } from '@/lib/useAction'
import { useAuth } from '@/contexts/AuthContext'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Dialog, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { useToast } from '@/components/ui/toast'
import { formatDate, formatCurrency, cn, todayIST, normalizeIndianMobile } from '@/lib/utils'
import type { Application, ApplicationStatus, PaymentMode } from '@/types/database'
import {
  Search, Eye, CheckCircle, XCircle, Clock, FileText, Phone,
  Briefcase, BedDouble, Snowflake, Edit, UserCheck, ShieldAlert,
  Building2, KeyRound, Banknote, Calendar, Check, AlertTriangle, ArrowRight,
  ClipboardList, RefreshCw,
  CalendarClock,
} from 'lucide-react'
import { ReserveBedDialog } from '@/components/BedDialogs'

type QueueTab = 'pending' | 'ready' | 'rejected' | 'all'

export function ApplicationsPage() {
  const {
    applications,
    residents,
    beds,
    rooms,
    roomTypes,
    cashAccounts,
    acRooms,
    updateApplicationStatus,
    updateApplicationDetails,
    allocateBed,
    refreshApplications,
    loadApplicationDocuments,
    accountByKind,
    acRentPerHead,
    requireAdvanceOnAdmission,
    bedReservations,
  } = useDemoData()
  const { profile, isAdmin } = useAuth()
  const { addToast } = useToast()

  const isStaff = profile?.role === 'admin' || profile?.role === 'staff'

  // Tab & search
  const [tab, setTab] = useState<QueueTab>('pending')
  const [search, setSearch] = useState('')
  const [isSyncing, setIsSyncing] = useState(false)
  const [lastSyncTime, setLastSyncTime] = useState<Date>(new Date())

  // Dialogs
  const [selectedAppSnapshot, setSelectedApp] = useState<Application | null>(null)
  // Always show the live record, so an approval, edit or freshly loaded document appears at once
  const selectedApp = selectedAppSnapshot
    ? (applications.find(a => a.id === selectedAppSnapshot.id) || selectedAppSnapshot)
    : null
  const selectedAppId = selectedAppSnapshot?.id
  const [viewDocument, setViewDocument] = useState<{ title: string; src: string } | null>(null)
  const [editApp, setEditApp] = useState<Application | null>(null)
  const [rejectDialog, setRejectDialog] = useState(false)
  const [rejectNote, setRejectNote] = useState('')
  const [allocateDialog, setAllocateDialog] = useState(false)
  const [reserveFor, setReserveFor] = useState<Application | null>(null)

  // Allocation form state
  const [selectedRoomTypeId, setSelectedRoomTypeId] = useState('')
  const [selectedBedId, setSelectedBedId] = useState('')
  const [checkInDate, setCheckInDate] = useState(todayIST())
  const [customMonthlyRent, setCustomMonthlyRent] = useState('')
  const [depositAmount, setDepositAmount] = useState('')
  const [advanceReceived, setAdvanceReceived] = useState(true)
  const [advanceAccountId, setAdvanceAccountId] = useState('') // empty = Rent Cash
  const { run, busy } = useAction()
  const [isSubmitting, setIsSubmitting] = useState(false)

  // New submissions arrive through the live channel; this is a safety net: refresh when the
  // screen is opened, when the tab is looked at again, and once a minute.
  useEffect(() => {
    const refresh = () => {
      refreshApplications().then(() => setLastSyncTime(new Date()))
    }
    refresh()
    const interval = setInterval(refresh, 60000)
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refreshApplications])

  // Uploaded files are fetched only for the application being looked at
  useEffect(() => {
    if (selectedAppId) loadApplicationDocuments(selectedAppId)
  }, [selectedAppId, loadApplicationDocuments])

  const handleManualSync = async () => {
    setIsSyncing(true)
    try {
      await refreshApplications()
      setLastSyncTime(new Date())
      addToast({ type: 'info', title: 'Checked for new applications' })
    } finally {
      setIsSyncing(false)
    }
  }

  const localRoomTypeId = (id: string | null | undefined): string =>
    id && roomTypes.some(rt => rt.id === id) ? id : ''
  const preferredRoomName = (app: Application): string =>
    app.preferred_room_type?.name || roomTypes.find(rt => rt.id === localRoomTypeId(app.preferred_room_type_id))?.name || 'Any room'

  // Edit form state
  const [editForm, setEditForm] = useState({
    full_name: '',
    phone: '',
    email: '',
    dob: '',
    permanent_address: '',
    occupation: '',
    institution_or_employer: '',
    id_proof_type: '',
    id_proof_no: '',
    emergency_name: '',
    emergency_relation: '',
    emergency_phone: '',
  })

  // Helper for pending status: status === 'pending_approval' (plus submitted/under_review for compatibility)
  const isPendingStatus = (status: string) => status === 'pending_approval' || status === 'submitted' || status === 'under_review'

  // Pending counts
  const pendingCount = applications.filter(a => isPendingStatus(a.status)).length
  const admittedAppIds = new Set(residents.map(r => r.application_id))
  const readyCount = applications.filter(a => a.status === 'approved' && !a.review_note?.includes('bed allocated') && !admittedAppIds.has(a.id)).length
  const rejectedCount = applications.filter(a => a.status === 'rejected').length

  // Set of application IDs that already hold an active bed / resident record (H2)
  const activeResidentAppIds = useMemo(() => {
    return new Set(residents.filter(r => r.status === 'active' || r.status === 'notice').map(r => r.application_id))
  }, [residents])

  // Applications whose resident has already checked out: never offer a bed again
  const checkedOutAppIds = useMemo(() => {
    return new Set(residents.filter(r => r.status === 'checked_out' || r.status === 'vacated').map(r => r.application_id))
  }, [residents])

  // Filtered applications
  const filtered = useMemo(() => {
    return applications
      .filter(a => {
        if (tab === 'pending') return isPendingStatus(a.status)
        if (tab === 'ready') return a.status === 'approved' && !a.review_note?.includes('bed allocated') && !activeResidentAppIds.has(a.id) && !checkedOutAppIds.has(a.id)
        if (tab === 'rejected') return a.status === 'rejected'
        return true
      })
      .filter(a => {
        if (!search) return true
        const q = search.toLowerCase()
        return a.full_name.toLowerCase().includes(q) ||
          a.ref_no.toLowerCase().includes(q) ||
          a.phone.includes(q) ||
          a.occupation.toLowerCase().includes(q)
      })
      .sort((a, b) => new Date(b.submitted_at).getTime() - new Date(a.submitted_at).getTime())
  }, [applications, tab, search, activeResidentAppIds, checkedOutAppIds])

  // A bed held for an applicant who will join later
  const reservationByApp = useMemo(() => {
    const map = new Map<string, (typeof bedReservations)[number]>()
    for (const r of bedReservations) if (r.application_id) map.set(r.application_id, r)
    return map
  }, [bedReservations])
  const heldBedLabel = (appId: string): string | null => {
    const held = reservationByApp.get(appId)
    if (!held) return null
    const bed = beds.find(b => b.id === held.bed_id)
    const room = rooms.find(r => r.id === bed?.room_id)
    return `Room ${room?.room_no || '—'} · Bed ${bed?.bed_label || '—'}`
  }

  // Vacant beds filtered by room type, plus the bed that is being held for this applicant
  const heldBedId = selectedAppId ? reservationByApp.get(selectedAppId)?.bed_id : undefined
  const availableBedsByType = useMemo(() => {
    if (!selectedRoomTypeId) return []
    const roomsOfType = rooms.filter(r => r.room_type_id === selectedRoomTypeId && r.is_active)
    return beds
      .filter(b => (b.status === 'available' || b.id === heldBedId) && roomsOfType.some(r => r.id === b.room_id))
      .map(b => {
        const room = rooms.find(r => r.id === b.room_id)
        const rt = roomTypes.find(t => t.id === room?.room_type_id)
        const hasAC = room ? (acRooms.has(room.id) || acRooms.has(`room-${room.room_no}`)) : false
        return { bed: b, room, roomType: rt, hasAC }
      })
      .sort((a, b) => Number(b.bed.id === heldBedId) - Number(a.bed.id === heldBedId))
  }, [selectedRoomTypeId, beds, rooms, roomTypes, acRooms, heldBedId])

  const selectedRoomType = roomTypes.find(rt => rt.id === selectedRoomTypeId)

  // Open Edit
  const handleOpenEdit = (app: Application) => {
    setEditApp(app)
    setEditForm({
      full_name: app.full_name,
      phone: app.phone,
      email: app.email || '',
      dob: app.dob || '',
      permanent_address: app.permanent_address,
      occupation: app.occupation,
      institution_or_employer: app.institution_or_employer,
      id_proof_type: app.id_proof_type,
      id_proof_no: app.id_proof_no,
      emergency_name: app.emergency_name,
      emergency_relation: app.emergency_relation,
      emergency_phone: app.emergency_phone,
    })
  }

  // Save Edit
  const handleSaveEdit = async () => {
    if (!editApp) return
    const phone = normalizeIndianMobile(editForm.phone)
    const emergencyPhone = normalizeIndianMobile(editForm.emergency_phone)
    if (editForm.full_name.trim().length < 2) {
      addToast({ type: 'error', title: 'Enter the applicant\u2019s full name' })
      return
    }
    if (!phone) {
      addToast({ type: 'error', title: 'Check the mobile number', description: 'Enter a 10-digit Indian mobile number.' })
      return
    }
    if (!emergencyPhone) {
      addToast({ type: 'error', title: 'Check the emergency contact number', description: 'Enter a 10-digit Indian mobile number.' })
      return
    }
    if (editForm.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(editForm.email.trim())) {
      addToast({ type: 'error', title: 'Check the email address' })
      return
    }
    const saved = await run(() => updateApplicationDetails(editApp.id, {
      ...editForm,
      full_name: editForm.full_name.trim(),
      phone,
      emergency_phone: emergencyPhone,
      email: editForm.email.trim() || null,
    }), 'Details not saved')
    if (!saved.ok) return
    addToast({
      type: 'success',
      title: 'Details Updated',
      description: `Applicant ${editForm.full_name}'s information has been corrected.`
    })
    setEditApp(null)
  }

  // Approve -> Moves to "Ready for Room Allocation"
  const handleApproveOnly = async (app: Application) => {
    const saved = await run(
      () => updateApplicationStatus(app.id, 'approved', 'Verified and approved by staff. Ready for room allocation.'),
      'Application not approved'
    )
    if (!saved.ok) return
    addToast({
      type: 'success',
      title: 'Application Approved',
      description: `${app.full_name} is now approved. Bed can now be allocated.`
    })
    setSelectedApp(null)
  }

  // Open Allocation
  // The usual advance (two months' rent) is suggested only when an advance is required;
  // when it is optional the box starts empty so none is recorded by accident
  const suggestedAdvance = (rate: number): string => (requireAdvanceOnAdmission ? String(rate * 2) : '')

  const handleOpenAllocate = (app: Application) => {
    if (activeResidentAppIds.has(app.id)) {
      addToast({ type: 'error', title: 'Already admitted', description: `${app.full_name} already holds a bed.` })
      return
    }
    setSelectedApp(app)
    setSelectedBedId('')
    setCheckInDate(todayIST())
    setAdvanceReceived(true)
    const preferredId = localRoomTypeId(app.preferred_room_type_id)
    // If a bed is being held for her, start on that bed
    const held = reservationByApp.get(app.id)
    const heldBed = held ? beds.find(b => b.id === held.bed_id) : undefined
    const heldRoom = heldBed ? rooms.find(r => r.id === heldBed.room_id) : undefined
    if (heldBed && heldRoom) {
      const heldType = roomTypes.find(t => t.id === heldRoom.room_type_id)
      const heldAC = acRooms.has(heldRoom.id) || acRooms.has(`room-${heldRoom.room_no}`)
      const rate = heldAC ? acRentPerHead : (heldType?.rent_per_head || 0)
      setSelectedRoomTypeId(heldRoom.room_type_id)
      setSelectedBedId(heldBed.id)
      setCustomMonthlyRent(rate ? String(rate) : '')
      setDepositAmount(rate ? suggestedAdvance(rate) : '')
      setAllocateDialog(true)
      return
    }
    setSelectedRoomTypeId(preferredId)
    const rt = roomTypes.find(t => t.id === preferredId)
    setCustomMonthlyRent(rt ? String(rt.rent_per_head) : '')
    setDepositAmount(rt ? suggestedAdvance(rt.rent_per_head) : '')
    setAllocateDialog(true)
  }

  // Confirm Bed Allocation
  const handleConfirmAllocate = async () => {
    if (!selectedApp || !selectedBedId || !checkInDate || isSubmitting) return
    if (checkInDate > todayIST()) {
      addToast({ type: 'error', title: 'Check the admission date', description: 'The admission date cannot be in the future.' })
      return
    }

    const rent = Number(customMonthlyRent)
    // No advance is the same as ₹0; whether one must be taken is a setting
    const deposit = depositAmount.trim() === '' ? 0 : Number(depositAmount)

    // C1: Block Confirm until the amounts are valid
    if (isNaN(rent) || rent <= 0) {
      addToast({
        type: 'error',
        title: 'Monthly Rent Required',
        description: 'Please enter a valid monthly rent amount greater than ₹0.'
      })
      return
    }

    if (isNaN(deposit) || deposit < 0) {
      addToast({ type: 'error', title: 'Check the advance amount', description: 'The advance cannot be less than ₹0.' })
      return
    }
    if (requireAdvanceOnAdmission && deposit <= 0) {
      addToast({
        type: 'error',
        title: 'Advance required',
        description: 'Enter the advance amount. An admin can make the advance optional under Settings.'
      })
      return
    }

    setIsSubmitting(true)

    try {
      await allocateBed(
        selectedApp.id,
        selectedBedId,
        checkInDate,
        deposit,
        rent,
        advanceReceived,
        advanceAccountId || accountByKind('rent_collection')?.id
      )

      addToast({
        type: 'success',
        title: 'Resident Enrolled Successfully',
        description: deposit <= 0
          ? `${selectedApp.full_name} now holds the bed. Her entrance PIN is on her resident profile. No advance was taken.`
          : advanceReceived
          ? `${selectedApp.full_name} now holds the bed. Her entrance PIN is on her resident profile, and the advance is in the cash book.`
          : `${selectedApp.full_name} now holds the bed. The advance is NOT yet received — record it from her resident profile when she pays.`
      })

      setAllocateDialog(false)
      setSelectedApp(null)
      setSelectedBedId('')
      setSelectedRoomTypeId('')
      setDepositAmount('')
      setCustomMonthlyRent('')
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Bed not allocated',
        description: err instanceof Error ? err.message : 'Please try again.'
      })
    } finally {
      setIsSubmitting(false)
    }
  }

  // Reject Application
  const handleReject = async () => {
    if (!selectedApp || !rejectNote.trim()) {
      addToast({ type: 'error', title: 'Reason Required', description: 'Please provide a reason for rejection.' })
      return
    }
    const target = selectedApp
    const saved = await run(() => updateApplicationStatus(target.id, 'rejected', rejectNote.trim()), 'Application not rejected')
    if (!saved.ok) return
    addToast({
      type: 'info',
      title: 'Application Rejected',
      description: `${selectedApp.full_name} moved to rejected queue.`
    })
    setRejectDialog(false)
    setSelectedApp(null)
    setRejectNote('')
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-lg font-semibold">New admissions</h2>
          <p className="text-sm text-muted-foreground">
            Review each application, approve or reject it, then allocate a bed{requireAdvanceOnAdmission ? ' and collect the advance' : ''}.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1 lg:w-72">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Search applications"
              placeholder="Search name, reference, phone…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
          <Button
            variant="outline"
            size="icon"
            onClick={handleManualSync}
            disabled={isSyncing}
            aria-label="Check for new applications"
            title={`Last checked ${lastSyncTime.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}`}
            className="shrink-0"
          >
            <RefreshCw className={cn("h-4 w-4", isSyncing && "animate-spin")} />
          </Button>
        </div>
      </div>

      {/* Verification queue */}
      <div role="tablist" aria-label="Application queues" className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 scrollbar-none sm:mx-0 sm:px-0">
        {([
          { value: 'pending', label: 'To review', count: pendingCount, icon: Clock, alert: true },
          { value: 'ready', label: 'Ready for a bed', count: readyCount, icon: UserCheck, alert: false },
          { value: 'rejected', label: 'Rejected', count: rejectedCount, icon: XCircle, alert: false },
          { value: 'all', label: 'All', count: applications.length, icon: ClipboardList, alert: false },
        ] as const).map((queue) => (
          <button
            key={queue.value}
            type="button"
            role="tab"
            aria-selected={tab === queue.value}
            onClick={() => setTab(queue.value)}
            className={cn(
              "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              tab === queue.value
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <queue.icon className="h-4 w-4" />
            {queue.label}
            <span className={cn(
              "flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-bold",
              queue.alert && queue.count > 0 ? "bg-destructive text-destructive-foreground" : "bg-muted text-muted-foreground"
            )}>
              {queue.count}
            </span>
          </button>
        ))}
      </div>

      {/* Applications List */}
      {filtered.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="p-10 text-center space-y-2">
            <ClipboardList className="h-10 w-10 text-muted-foreground mx-auto opacity-50" />
            <h3 className="font-semibold text-base">
              {search ? 'No match' : tab === 'pending' ? 'Nothing to review' : 'Nothing here'}
            </h3>
            <p className="text-sm text-muted-foreground max-w-sm mx-auto">
              {search
                ? `No application matches "${search}".`
                : tab === 'pending'
                  ? 'New applications from the QR form appear here automatically.'
                  : tab === 'ready'
                    ? 'Approved applicants waiting for a bed appear here.'
                    : 'No applications in this list yet.'}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((app) => {
            const isAllocated = activeResidentAppIds.has(app.id)
            const isCheckedOut = !isAllocated && checkedOutAppIds.has(app.id)
            const isApproved = app.status === 'approved' && !isAllocated && !isCheckedOut
            const isPending = isPendingStatus(app.status)
            const isRejected = app.status === 'rejected'

            return (
              <Card
                key={app.id}
                className="hover:shadow-md transition-shadow cursor-pointer border flex flex-col justify-between"
                onClick={() => setSelectedApp(app)}
              >
                <CardContent className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-sm text-foreground">{app.full_name}</span>
                        {isPending && (
                          <Badge variant="outline" className="text-[10px] bg-amber-50 text-amber-700 border-amber-200">
                            Pending Approval
                          </Badge>
                        )}
                        {isApproved && (
                          <Badge variant="outline" className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-200">
                            Approved · Ready
                          </Badge>
                        )}
                        {isRejected && (
                          <Badge variant="destructive" className="text-[10px]">
                            Rejected
                          </Badge>
                        )}
                      </div>
                      <p className="text-[11px] text-muted-foreground font-mono mt-0.5">
                        {app.ref_no} · {formatDate(app.submitted_at)}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="-mr-2 -mt-1 text-muted-foreground hover:text-foreground shrink-0"
                      aria-label={`View ${app.full_name}'s application`}
                      onClick={(e) => {
                        e.stopPropagation()
                        setSelectedApp(app)
                      }}
                    >
                      <Eye className="h-4 w-4" />
                    </Button>
                  </div>

                  <div className="text-xs space-y-1 text-muted-foreground border-t pt-2">
                    <p className="flex items-center gap-1.5">
                      <Phone className="h-3 w-3 text-primary" />
                      <strong className="text-foreground">{app.phone}</strong>
                    </p>
                    <p className="flex items-center gap-1.5">
                      <Briefcase className="h-3 w-3" />
                      <span>{app.occupation} · {app.institution_or_employer}</span>
                    </p>
                    <p className="flex items-center gap-1.5">
                      <BedDouble className="h-3 w-3" />
                      <span>Prefers: <strong>{preferredRoomName(app)}</strong></span>
                      {app.preferred_ac === 'yes' && <span className="text-blue-600 font-semibold">(AC)</span>}
                    </p>
                    {reservationByApp.get(app.id) && (
                      <p className="flex items-center gap-1.5 font-medium text-yellow-800">
                        <CalendarClock className="h-3 w-3" />
                        <span>Bed held: {heldBedLabel(app.id)} · joining {formatDate(reservationByApp.get(app.id)?.expected_join_date)}</span>
                      </p>
                    )}
                  </div>

                  {app.review_note && (
                    <div className="bg-muted/40 p-2 rounded text-[11px] text-muted-foreground">
                      <strong>Note: </strong>{app.review_note}
                    </div>
                  )}

                  {/* Direct Action Bar on card */}
                  <div className="pt-2 border-t flex items-center justify-between gap-2" onClick={(e) => e.stopPropagation()}>
                    {isPending && isStaff && (
                      <>
                        {isAdmin && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="gap-1"
                            onClick={() => handleOpenEdit(app)}
                          >
                            <Edit className="h-3.5 w-3.5" /> Edit
                          </Button>
                        )}
                        <div className="ml-auto flex gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                            onClick={() => {
                              setRejectNote('')
                              setSelectedApp(app)
                              setRejectDialog(true)
                            }}
                          >
                            Reject
                          </Button>
                          <Button
                            size="sm"
                            className="gap-1 bg-emerald-600 hover:bg-emerald-700 text-white"
                            disabled={busy}
                            onClick={() => handleApproveOnly(app)}
                          >
                            <CheckCircle className="h-3.5 w-3.5" /> Approve
                          </Button>
                        </div>
                      </>
                    )}

                    {isApproved && isStaff && (
                      <div className="flex w-full flex-col gap-2">
                        <Button
                          className="w-full gap-1.5"
                          onClick={() => handleOpenAllocate(app)}
                        >
                          <BedDouble className="h-4 w-4" />
                          {requireAdvanceOnAdmission ? 'Allocate bed & collect advance' : 'Allocate bed'}
                        </Button>
                        {!reservationByApp.get(app.id) && (
                          <Button variant="outline" className="w-full gap-1.5" onClick={() => setReserveFor(app)}>
                            <CalendarClock className="h-4 w-4" /> Joining later — reserve a bed
                          </Button>
                        )}
                      </div>
                    )}

                    {isAllocated && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                        <CheckCircle className="h-3.5 w-3.5" /> Admitted — see Residents
                      </span>
                    )}

                    {isCheckedOut && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                        <CheckCircle className="h-3.5 w-3.5" /> Checked out — see Vacated Residents
                      </span>
                    )}

                    {isRejected && (
                      <span className="text-[11px] text-destructive italic">
                        Reason: {app.review_note || 'Rejected by staff'}
                      </span>
                    )}
                  </div>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      {/* ── Detail Inspection Dialog ── */}
      {/* Full-size document viewer */}
      <Dialog open={!!viewDocument} onClose={() => setViewDocument(null)} size="lg">
        {viewDocument && (
          <div className="space-y-3">
            <DialogHeader>
              <DialogTitle>{viewDocument.title}</DialogTitle>
            </DialogHeader>
            <img src={viewDocument.src} alt={viewDocument.title} className="mx-auto max-h-[75vh] w-auto max-w-full rounded border" />
          </div>
        )}
      </Dialog>

      <Dialog open={!!selectedApp && !allocateDialog && !rejectDialog && !editApp && !viewDocument} onClose={() => setSelectedApp(null)} size="lg">
        {selectedApp && (
          <div className="space-y-4">
            <DialogHeader>
              <div className="flex items-center justify-between">
                <DialogTitle className="flex items-center gap-2 text-lg">
                  <FileText className="h-5 w-5 text-primary" />
                  {selectedApp.full_name}
                </DialogTitle>
                <Badge variant="outline" className="font-mono text-xs">
                  {selectedApp.ref_no}
                </Badge>
              </div>
              <DialogDescription className="text-xs">
                Submitted on {formatDate(selectedApp.submitted_at)} · Status: <strong>{selectedApp.status.toUpperCase()}</strong>
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 text-xs max-h-[65vh] overflow-y-auto pr-1">
              {/* Profile Grid */}
              <div className="grid grid-cols-2 gap-3 p-3 bg-muted/30 rounded-xl border">
                <div><span className="text-muted-foreground block text-[10px]">DOB</span><strong className="text-foreground">{selectedApp.dob ? formatDate(selectedApp.dob) : 'Not recorded'}</strong></div>
                <div><span className="text-muted-foreground block text-[10px]">Phone</span><strong className="text-foreground">{selectedApp.phone}</strong></div>
                {selectedApp.email && <div><span className="text-muted-foreground block text-[10px]">Email</span><strong className="text-foreground">{selectedApp.email}</strong></div>}
                <div><span className="text-muted-foreground block text-[10px]">ID Proof</span><strong className="text-foreground">{selectedApp.id_proof_type}: {selectedApp.id_proof_no}</strong></div>
                <div><span className="text-muted-foreground block text-[10px]">Occupation</span><strong className="text-foreground">{selectedApp.occupation}</strong></div>
                <div><span className="text-muted-foreground block text-[10px]">Institution / Employer</span><strong className="text-foreground">{selectedApp.institution_or_employer}</strong></div>
                <div className="col-span-2"><span className="text-muted-foreground block text-[10px]">Permanent Address</span><strong className="text-foreground">{selectedApp.permanent_address}</strong></div>
              </div>

              {/* Preferences */}
              <div className="p-3 bg-muted/30 rounded-xl border space-y-1">
                <span className="text-muted-foreground text-[10px] uppercase font-bold tracking-wider">Accommodation Preference</span>
                <p className="text-foreground font-medium">
                  {selectedApp.preferred_room_type?.name || 'Any Room Type'} · AC: <strong className="capitalize">{selectedApp.preferred_ac}</strong>
                </p>
              </div>

              {/* Emergency Contact */}
              <div className="p-3 bg-muted/30 rounded-xl border space-y-1">
                <span className="text-muted-foreground text-[10px] uppercase font-bold tracking-wider">Emergency Contact</span>
                <div className="grid grid-cols-3 gap-2 pt-1">
                  <div><span className="text-muted-foreground text-[10px]">Name:</span> <strong className="block">{selectedApp.emergency_name}</strong></div>
                  <div><span className="text-muted-foreground text-[10px]">Relation:</span> <strong className="block">{selectedApp.emergency_relation}</strong></div>
                  <div><span className="text-muted-foreground text-[10px]">Phone:</span> <strong className="block">{selectedApp.emergency_phone}</strong></div>
                </div>
              </div>

              {/* Uploaded documents: tap to view full size */}
              <div className="p-3 bg-muted/30 rounded-xl border space-y-2">
                <span className="text-muted-foreground text-[10px] uppercase font-bold tracking-wider">Uploaded documents</span>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {([
                    { kind: 'photo', title: 'Applicant photo', required: true },
                    { kind: 'id_proof', title: `${selectedApp.id_proof_type} (${selectedApp.id_proof_no})`, required: true },
                    { kind: 'certificate', title: 'Certificate', required: false },
                  ] as const).map((slot) => {
                    const doc = selectedApp.documents?.find(d => d.kind === slot.kind)
                    const src = doc?.storage_path || ''
                    const isImage = src.startsWith('data:image')
                    if (!doc && !slot.required) return null
                    return (
                      <div key={slot.kind} className="rounded-lg border bg-background p-3 text-center space-y-2">
                        {isImage ? (
                          <button
                            type="button"
                            onClick={() => setViewDocument({ title: slot.title, src })}
                            className="mx-auto block rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            aria-label={`View ${slot.title} full size`}
                          >
                            <img src={src} alt={slot.title} className="mx-auto h-24 w-full max-w-[160px] rounded border bg-muted/20 object-cover" />
                          </button>
                        ) : src ? (
                          <a
                            href={src}
                            download={`${selectedApp.ref_no}-${slot.kind}`}
                            className="mx-auto flex h-24 w-full max-w-[160px] items-center justify-center rounded border bg-blue-50 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                          >
                            Download file
                          </a>
                        ) : (
                          <div className="mx-auto flex h-24 w-full max-w-[160px] items-center justify-center rounded border border-dashed bg-muted/30 px-2 text-xs text-muted-foreground">
                            {doc ? 'Loading…' : 'Not received'}
                          </div>
                        )}
                        <div>
                          <span className="block break-words text-xs font-semibold">{slot.title}</span>
                          {doc ? (
                            <Badge variant="outline" className="mt-0.5 bg-emerald-50 text-[10px] text-emerald-700">Uploaded</Badge>
                          ) : (
                            <Badge variant="warning" className="mt-0.5 text-[10px]">Not received — ask the applicant</Badge>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>

              {selectedApp.review_note && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900">
                  <span className="text-[10px] font-bold uppercase">Staff Review Note</span>
                  <p className="mt-0.5">{selectedApp.review_note}</p>
                </div>
              )}
            </div>

            {/* Modal Actions */}
            {isStaff && (
              <div className="flex flex-wrap gap-2 pt-2 border-t">
                {isPendingStatus(selectedApp.status) && (
                  <>
                    {isAdmin && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleOpenEdit(selectedApp)}
                        className="text-xs"
                      >
                        <Edit className="h-3.5 w-3.5 mr-1" /> Edit Details
                      </Button>
                    )}
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => { setRejectNote(''); setRejectDialog(true) }}
                      className="text-xs"
                    >
                      <XCircle className="h-3.5 w-3.5 mr-1" /> Reject
                    </Button>
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => handleApproveOnly(selectedApp)}
                      className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                    >
                      <CheckCircle className="h-3.5 w-3.5 mr-1" /> Approve
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => handleOpenAllocate(selectedApp)}
                      className="text-xs bg-[#10375C] hover:bg-[#10375C]/90 text-white ml-auto"
                    >
                      <BedDouble className="h-3.5 w-3.5 mr-1" /> Allocate bed
                    </Button>
                  </>
                )}

                {selectedApp.status === 'approved' && !activeResidentAppIds.has(selectedApp.id) && (
                  <Button
                    onClick={() => handleOpenAllocate(selectedApp)}
                    className="w-full gap-1.5"
                  >
                    <BedDouble className="h-4 w-4" />
                    {requireAdvanceOnAdmission ? 'Allocate bed & collect advance' : 'Allocate bed'}
                  </Button>
                )}
                {activeResidentAppIds.has(selectedApp.id) && (
                  <p className="flex w-full items-center gap-1.5 text-sm font-medium text-emerald-700">
                    <CheckCircle className="h-4 w-4" /> Admitted — manage her under Residents
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </Dialog>

      {/* ── Edit Applicant Details Dialog ── */}
      <Dialog open={!!editApp} onClose={() => setEditApp(null)}>
        {editApp && (
          <div className="space-y-4">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base">
                <Edit className="h-4 w-4 text-primary" />
                Correct Applicant Details — {editApp.ref_no}
              </DialogTitle>
              <DialogDescription className="text-xs">
                Fix typographical errors before approving the application.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3 text-xs max-h-[60vh] overflow-y-auto pr-1">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs">Full Name *</Label>
                  <Input
                    value={editForm.full_name}
                    onChange={(e) => setEditForm({ ...editForm, full_name: e.target.value })}
                    className="text-xs mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">Phone (10 digits) *</Label>
                  <Input
                    value={editForm.phone}
                    onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                    className="text-xs mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">Date of Birth</Label>
                  <Input
                    type="date"
                    value={editForm.dob}
                    onChange={(e) => setEditForm({ ...editForm, dob: e.target.value })}
                    className="text-xs mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">Email</Label>
                  <Input
                    value={editForm.email}
                    onChange={(e) => setEditForm({ ...editForm, email: e.target.value })}
                    className="text-xs mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">Occupation</Label>
                  <Input
                    value={editForm.occupation}
                    onChange={(e) => setEditForm({ ...editForm, occupation: e.target.value })}
                    className="text-xs mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">Institution / Employer</Label>
                  <Input
                    value={editForm.institution_or_employer}
                    onChange={(e) => setEditForm({ ...editForm, institution_or_employer: e.target.value })}
                    className="text-xs mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">ID Proof Type</Label>
                  <Input
                    value={editForm.id_proof_type}
                    onChange={(e) => setEditForm({ ...editForm, id_proof_type: e.target.value })}
                    className="text-xs mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">ID Proof Number</Label>
                  <Input
                    value={editForm.id_proof_no}
                    onChange={(e) => setEditForm({ ...editForm, id_proof_no: e.target.value })}
                    className="text-xs mt-1"
                  />
                </div>
                <div className="col-span-2">
                  <Label className="text-xs">Permanent Address</Label>
                  <Input
                    value={editForm.permanent_address}
                    onChange={(e) => setEditForm({ ...editForm, permanent_address: e.target.value })}
                    className="text-xs mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">Emergency Contact Name</Label>
                  <Input
                    value={editForm.emergency_name}
                    onChange={(e) => setEditForm({ ...editForm, emergency_name: e.target.value })}
                    className="text-xs mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">Emergency Phone</Label>
                  <Input
                    value={editForm.emergency_phone}
                    onChange={(e) => setEditForm({ ...editForm, emergency_phone: e.target.value })}
                    className="text-xs mt-1"
                  />
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setEditApp(null)} className="text-xs">
                Cancel
              </Button>
              <Button size="sm" onClick={handleSaveEdit} disabled={busy} className="text-xs">
                Save Corrections
              </Button>
            </DialogFooter>
          </div>
        )}
      </Dialog>

      {/* ── Room & Bed Allocation Dialog (Approved Applicants Only!) ── */}
      <Dialog
        open={allocateDialog}
        onClose={() => {
          setAllocateDialog(false)
          setSelectedBedId('')
          setSelectedRoomTypeId('')
          setDepositAmount('')
          setCustomMonthlyRent('')
        }}
      >
        <div className="space-y-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <BedDouble className="h-5 w-5 text-primary" />
              Room Allocation & Advance Collection
            </DialogTitle>
            <DialogDescription className="text-xs">
              Applicant: <strong>{selectedApp?.full_name}</strong> · Ref: <strong>{selectedApp?.ref_no}</strong>
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 text-xs max-h-[65vh] overflow-y-auto pr-1">
            {/* Step 1: Select Room Type */}
            <div>
              <Label className="text-xs font-semibold uppercase text-muted-foreground tracking-wider">
                1. Select Room Type
              </Label>
              <div className="grid grid-cols-3 gap-2 mt-1.5">
                {roomTypes.map((rt) => {
                  const vacantCount = beds.filter(
                    b => b.status === 'available' && rooms.filter(r => r.room_type_id === rt.id && r.is_active).some(r => r.id === b.room_id)
                  ).length
                  const isSelected = selectedRoomTypeId === rt.id

                  return (
                    <button
                      key={rt.id}
                      type="button"
                      onClick={() => {
                        setSelectedRoomTypeId(rt.id)
                        setSelectedBedId('')
                        setCustomMonthlyRent(String(rt.rent_per_head))
                        setDepositAmount(suggestedAdvance(rt.rent_per_head))
                      }}
                      disabled={vacantCount === 0}
                      className={`p-2.5 rounded-xl border text-center transition-all ${
                        isSelected
                          ? 'border-primary bg-primary/10 ring-2 ring-primary/20 shadow-sm'
                          : 'hover:border-primary/40'
                      } ${vacantCount === 0 ? 'opacity-40 cursor-not-allowed bg-muted/30' : ''}`}
                    >
                      <p className="font-bold text-xs">{rt.name}</p>
                      <p className="text-[11px] text-muted-foreground">{formatCurrency(rt.rent_per_head)}/mo</p>
                      <Badge
                        variant={vacantCount > 0 ? 'success' : 'destructive'}
                        className="mt-1 text-[9px] px-1 py-0"
                      >
                        {vacantCount} vacant
                      </Badge>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Step 2: Select Vacant Bed (Only available beds shown!) */}
            {selectedRoomTypeId && (
              <div>
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-semibold uppercase text-muted-foreground tracking-wider">
                    2. Select Vacant Bed ({availableBedsByType.length} Available)
                  </Label>
                </div>
                <div className="max-h-44 overflow-y-auto mt-1.5 space-y-1.5 border rounded-xl p-2 bg-muted/20">
                  {availableBedsByType.length === 0 ? (
                    <p className="text-xs text-muted-foreground text-center py-4">
                      No vacant beds available in this category.
                    </p>
                  ) : (
                    availableBedsByType.map(({ bed, room, hasAC }) => {
                      const isBedSelected = selectedBedId === bed.id
                      const bedRate = hasAC ? acRentPerHead : (selectedRoomType?.rent_per_head || 8000)
                      return (
                        <div
                          key={bed.id}
                          onClick={() => {
                            setSelectedBedId(bed.id)
                            setCustomMonthlyRent(String(bedRate))
                            setDepositAmount(suggestedAdvance(bedRate))
                          }}
                          className={`flex items-center justify-between p-2.5 border rounded-lg cursor-pointer transition-colors ${
                            isBedSelected
                              ? 'border-primary bg-primary/10 shadow-sm'
                              : 'hover:border-primary/40 bg-background'
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            <input
                              type="radio"
                              name="bedSelect"
                              checked={isBedSelected}
                              onChange={() => {
                                setSelectedBedId(bed.id)
                                setCustomMonthlyRent(String(bedRate))
                                setDepositAmount(suggestedAdvance(bedRate))
                              }}
                              className="text-primary"
                            />
                            <div>
                              <p className="font-bold text-xs">
                                Room {room?.room_no} · Bed {bed.bed_label}
                              </p>
                              <p className="text-[10px] text-muted-foreground">
                                Floor {room?.floor} · {selectedRoomType?.name}
                                {hasAC && ' · ❄️ AC equipped'}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            {hasAC && <Snowflake className="h-3.5 w-3.5 text-blue-500" />}
                            {bed.id === heldBedId
                              ? <Badge variant="warning" className="text-[10px]">Held for her</Badge>
                              : <Badge variant="success" className="text-[10px]">Vacant</Badge>}
                          </div>
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            )}

            {/* Step 3: Terms & Advance Collection */}
            {selectedBedId && (
              <div className="space-y-3 p-3 bg-muted/40 rounded-xl border">
                <Label className="text-xs font-semibold uppercase text-muted-foreground tracking-wider block">
                  3. Terms & Advance Payment
                </Label>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-[11px]">Admission Date *</Label>
                    <Input
                      type="date"
                      value={checkInDate}
                      onChange={(e) => setCheckInDate(e.target.value)}
                      className="text-xs mt-1"
                    />
                  </div>
                  <div>
                    <Label className="text-[11px]">Monthly Rent (₹)</Label>
                    <Input
                      type="number"
                      value={customMonthlyRent}
                      onChange={(e) => setCustomMonthlyRent(e.target.value)}
                      className="text-xs mt-1 font-mono"
                    />
                  </div>
                </div>

                <div>
                  <Label htmlFor="admit-advance" className="text-[11px]">
                    Security Deposit / Advance Amount (₹) {requireAdvanceOnAdmission ? '*' : '(optional)'}
                  </Label>
                  <Input
                    id="admit-advance"
                    type="number"
                    min="0"
                    inputMode="numeric"
                    value={depositAmount}
                    onChange={(e) => setDepositAmount(e.target.value)}
                    placeholder={requireAdvanceOnAdmission ? '' : 'Leave empty if no advance is taken'}
                    className="text-xs mt-1 font-mono font-bold"
                  />
                  {!requireAdvanceOnAdmission && !(Number(depositAmount) > 0) && (
                    <p className="mt-1 text-[10px] text-muted-foreground">No advance will be recorded for this resident.</p>
                  )}
                </div>

                {/* Advance Received Checkbox & Account (only when an advance is entered) */}
                <div className={Number(depositAmount) > 0 ? 'p-3 bg-background rounded-lg border space-y-2' : 'hidden'}>
                  <label className="flex items-center gap-2 cursor-pointer text-xs font-medium">
                    <input
                      type="checkbox"
                      checked={advanceReceived}
                      onChange={(e) => setAdvanceReceived(e.target.checked)}
                      className="rounded text-primary h-4 w-4"
                    />
                    <span>Advance payment received from applicant right now</span>
                  </label>

                  {advanceReceived && (
                    <div className="pl-6 space-y-1">
                      <Label className="text-[10px] text-muted-foreground">Post to Cash Book Account:</Label>
                      <select
                        value={advanceAccountId || accountByKind('rent_collection')?.id || ''}
                        onChange={(e) => setAdvanceAccountId(e.target.value)}
                        className="w-full text-xs p-1.5 border rounded bg-background"
                      >
                        {cashAccounts.filter(a => a.is_active).map(acc => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name} — balance {formatCurrency(acc.balance || 0)}
                          </option>
                        ))}
                      </select>
                      <p className="text-[10px] text-emerald-600 flex items-center gap-1">
                        <Check className="h-3 w-3" />
                        Will automatically post <strong>{formatCurrency(Number(depositAmount) || 0)}</strong> as Cash IN
                      </p>
                    </div>
                  )}
                </div>

                <div className="p-2.5 bg-primary/10 border border-primary/20 rounded-lg text-xs space-y-1">
                  <p className="font-semibold text-primary flex items-center gap-1.5">
                    <KeyRound className="h-3.5 w-3.5" />
                    Resident PIN Generation:
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    A unique 4-digit entrance door PIN will be auto-generated and linked to {selectedApp?.full_name}.
                  </p>
                </div>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setAllocateDialog(false)
                setSelectedBedId('')
                setSelectedRoomTypeId('')
              }}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={
                !selectedBedId ||
                !checkInDate ||
                !customMonthlyRent ||
                Number(customMonthlyRent) <= 0 ||
                Number(depositAmount) < 0 ||
                (requireAdvanceOnAdmission && !(Number(depositAmount) > 0)) ||
                isSubmitting
              }
              onClick={handleConfirmAllocate}
              className="text-xs gap-1.5 bg-primary"
            >
              <Check className="h-4 w-4" />
              {isSubmitting ? 'Enrolling...' : 'Confirm Room Allocation & Enroll'}
            </Button>
          </DialogFooter>
        </div>
      </Dialog>

      {/* ── Reject Reason Dialog ── */}
      <Dialog open={rejectDialog} onClose={() => { setRejectDialog(false); setRejectNote('') }}>
        <div className="space-y-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-destructive">
              <AlertTriangle className="h-4 w-4" />
              Reject Application — {selectedApp?.full_name}
            </DialogTitle>
            <DialogDescription className="text-xs">
              A rejection reason is required for audit compliance and applicant records.
            </DialogDescription>
          </DialogHeader>

          <div>
            <Label className="text-xs">Reason for Rejection *</Label>
            <Textarea
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder="e.g. Incomplete ID proof, hostel rules disagreement, no vacancies for preferred block..."
              rows={3}
              className="text-xs mt-1"
            />
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => { setRejectDialog(false); setRejectNote('') }} className="text-xs">
              Cancel
            </Button>
            <Button variant="destructive" size="sm" onClick={handleReject} disabled={!rejectNote.trim() || busy} className="text-xs">
              Confirm Rejection
            </Button>
          </DialogFooter>
        </div>
      </Dialog>

      <ReserveBedDialog open={!!reserveFor} onClose={() => setReserveFor(null)} application={reserveFor} />
    </div>
  )
}
