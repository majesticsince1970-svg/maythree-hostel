import { useState, useMemo } from 'react'
import { useDemoData } from '@/contexts/DemoDataContext'
import { useAuth, MIN_PASSWORD_LENGTH, STAFF_EMAIL_DOMAIN } from '@/contexts/AuthContext'
import { useAction } from '@/lib/useAction'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { useToast } from '@/components/ui/toast'
import { formatCurrency } from '@/lib/utils'
import { Settings, BedDouble, Users, QrCode, Download, Edit, Plus, Trash2, Snowflake, ArrowRightLeft, ChevronLeft, ChevronRight, Key, Eye, EyeOff } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import type { StaffProfile, StaffRole } from '@/types/database'

const ROOMS_PER_PAGE = 20

/** Password input that is masked by default; never pre-filled with an existing password. */
function PasswordField({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="relative mt-1">
      <Input
        id={id}
        type={visible ? 'text' : 'password'}
        autoComplete="new-password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 pr-11"
      />
      <button
        type="button"
        onClick={() => setVisible(v => !v)}
        aria-label={visible ? 'Hide password' : 'Show password'}
        className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center text-muted-foreground hover:text-foreground"
      >
        {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  )
}

export function SettingsPage() {
  const {
    roomTypes, rooms, beds, acRooms,
    staffList,
    updateRoomType,
    addStaff, updateStaff, removeStaff, setStaffPassword,
    updateRoomConfig, addBedToRoom, removeBedFromRoom, toggleRoomAC,
    checkoutRentRule, setCheckoutRentRule,
    requireAdvanceOnAdmission, setRequireAdvanceOnAdmission,
  } = useDemoData()
  const { addToast } = useToast()
  const { profile } = useAuth()
  const { run, busy } = useAction()
  const [tab, setTab] = useState('rooms')

  // Edit Rent states
  const [editRentDialog, setEditRentDialog] = useState(false)
  const [editRentTypeId, setEditRentTypeId] = useState('')
  const [editRentValue, setEditRentValue] = useState('')

  // Add Staff states
  const [addStaffDialog, setAddStaffDialog] = useState(false)
  const [newStaffName, setNewStaffName] = useState('')
  const [newStaffEmail, setNewStaffEmail] = useState('')
  const [newStaffPassword, setNewStaffPassword] = useState('')
  const [newStaffRole, setNewStaffRole] = useState<StaffRole>('staff')

  // Edit Staff states
  const [editStaffDialog, setEditStaffDialog] = useState(false)
  const [editStaffName, setEditStaffName] = useState('')
  const [editStaffEmail, setEditStaffEmail] = useState('')
  const [editStaffRole, setEditStaffRole] = useState<StaffRole>('staff')
  const [editStaffUserId, setEditStaffUserId] = useState('')

  // Reset Password states
  const [resetPwdDialog, setResetPwdDialog] = useState(false)
  const [resetPwdStaff, setResetPwdStaff] = useState<StaffProfile | null>(null)
  const [newPasswordVal, setNewPasswordVal] = useState('')

  // Room config states
  const [roomConfigDialog, setRoomConfigDialog] = useState(false)
  const [configRoomId, setConfigRoomId] = useState('')
  const [configRoomNo, setConfigRoomNo] = useState('')
  const [configAction, setConfigAction] = useState<'change_type' | 'add_bed' | 'remove_bed' | 'toggle_ac'>('change_type')
  const [configNewTypeId, setConfigNewTypeId] = useState('')
  const [configRemoveBedId, setConfigRemoveBedId] = useState('')

  const [staffFormError, setStaffFormError] = useState('')
  const [deleteStaffTarget, setDeleteStaffTarget] = useState<StaffProfile | null>(null)

  // Room config pagination
  const [roomPage, setRoomPage] = useState(0)

  const qrUrl = typeof window !== 'undefined' ? `${window.location.origin}/apply` : '/apply'

  // Paginated rooms
  const totalPages = Math.ceil(rooms.length / ROOMS_PER_PAGE)
  const pagedRooms = useMemo(
    () => rooms.slice(roomPage * ROOMS_PER_PAGE, (roomPage + 1) * ROOMS_PER_PAGE),
    [rooms, roomPage]
  )

  // ── Handlers ──

  const handleEditRent = async () => {
    if (!editRentTypeId || !editRentValue) return
    const newRent = Number(editRentValue)
    if (isNaN(newRent) || newRent <= 0) {
      addToast({ type: 'error', title: 'Enter a rent above ₹0' })
      return
    }
    const saved = await run(() => updateRoomType(editRentTypeId, { rent_per_head: newRent }), 'Rent not updated')
    if (!saved.ok) return
    const typeName = roomTypes.find(rt => rt.id === editRentTypeId)?.name
    addToast({ type: 'success', title: 'Rent updated', description: `${typeName}: ${formatCurrency(newRent)}/head` })
    setEditRentDialog(false)
    setEditRentTypeId('')
    setEditRentValue('')
  }

  // Staff account rules shared by the add and edit forms
  const normaliseEmail = (input: string): string => {
    const clean = input.trim().toLowerCase()
    return clean.includes('@') ? clean : `${clean}@${STAFF_EMAIL_DOMAIN}`
  }

  const validateStaff = (
    input: { name: string; email: string; password: string; role: StaffRole },
    existingUserId: string | null
  ): { ok: true; email: string } | { ok: false; message: string } => {
    const name = input.name.trim()
    if (name.length < 2) return { ok: false, message: 'Enter the staff member\u2019s full name.' }
    if (!input.email.trim()) return { ok: false, message: 'Enter the email (or short name) they will sign in with.' }
    const email = normaliseEmail(input.email)
    if (!/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) return { ok: false, message: 'Enter a valid sign-in email.' }
    const clash = staffList.find(s => s.user_id !== existingUserId && (s.email || '').toLowerCase() === email)
    if (clash) return { ok: false, message: `${clash.name} already signs in with that email.` }
    if (!existingUserId && input.password.length < MIN_PASSWORD_LENGTH) {
      return { ok: false, message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` }
    }
    // Never leave the hostel without an admin, and never let an admin lock themselves out
    const existing = existingUserId ? staffList.find(s => s.user_id === existingUserId) : null
    if (existing && existing.role === 'admin' && input.role !== 'admin') {
      if (existing.user_id === profile?.user_id) return { ok: false, message: 'You cannot remove your own admin role.' }
      if (staffList.filter(s => s.role === 'admin').length <= 1) return { ok: false, message: 'At least one admin account is required.' }
    }
    return { ok: true, email }
  }

  const handleAddStaff = async () => {
    const check = validateStaff({ name: newStaffName, email: newStaffEmail, password: newStaffPassword, role: newStaffRole }, null)
    if (!check.ok) {
      setStaffFormError(check.message)
      return
    }
    const name = newStaffName.trim()
    const saved = await run(
      () => addStaff({ name, email: check.email, role: newStaffRole, password: newStaffPassword }),
      'Account not created'
    )
    if (!saved.ok) return
    addToast({ type: 'success', title: 'Staff account created', description: `${name} signs in with ${check.email}. They will be asked to choose their own password.` })
    setAddStaffDialog(false)
    setNewStaffName('')
    setNewStaffEmail('')
    setNewStaffPassword('')
    setNewStaffRole('staff')
    setStaffFormError('')
  }

  const handleEditStaff = async () => {
    const check = validateStaff({ name: editStaffName, email: editStaffEmail, password: '', role: editStaffRole }, editStaffUserId)
    if (!check.ok) {
      setStaffFormError(check.message)
      return
    }
    const saved = await run(
      () => updateStaff(editStaffUserId, { name: editStaffName.trim(), email: check.email, role: editStaffRole }),
      'Account not updated'
    )
    if (!saved.ok) return
    addToast({ type: 'success', title: 'Staff account updated', description: editStaffName.trim() })
    setEditStaffDialog(false)
    setStaffFormError('')
  }

  const handleResetPassword = async () => {
    if (!resetPwdStaff) return
    if (newPasswordVal.length < MIN_PASSWORD_LENGTH) {
      setStaffFormError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
      return
    }
    const target = resetPwdStaff
    const saved = await run(() => setStaffPassword(target.user_id, newPasswordVal), 'Password not changed')
    if (!saved.ok) return
    addToast({ type: 'success', title: 'Password changed', description: `Tell ${target.name} the new password in person. They will be asked to choose their own at next sign-in.` })
    setResetPwdDialog(false)
    setNewPasswordVal('')
    setStaffFormError('')
  }

  const requestDeleteStaff = (staff: StaffProfile) => {
    if (staff.user_id === profile?.user_id) {
      addToast({ type: 'error', title: 'You cannot delete your own account', description: 'Ask another admin to remove it.' })
      return
    }
    if (staff.role === 'admin' && staffList.filter(s => s.role === 'admin').length <= 1) {
      addToast({ type: 'error', title: 'At least one admin account is required' })
      return
    }
    setDeleteStaffTarget(staff)
  }

  const confirmDeleteStaff = async () => {
    if (!deleteStaffTarget) return
    const target = deleteStaffTarget
    const saved = await run(() => removeStaff(target.user_id), 'Account not removed')
    if (!saved.ok) return
    addToast({ type: 'info', title: 'Staff account removed', description: `${target.name} can no longer sign in.` })
    setDeleteStaffTarget(null)
  }

  const openEditStaff = (staff: StaffProfile) => {
    setEditStaffUserId(staff.user_id)
    setEditStaffName(staff.name)
    setEditStaffEmail(staff.email || '')
    setEditStaffRole(staff.role)
    setStaffFormError('')
    setEditStaffDialog(true)
  }

  const openResetPassword = (staff: StaffProfile) => {
    setResetPwdStaff(staff)
    setNewPasswordVal('')
    setStaffFormError('')
    setResetPwdDialog(true)
  }

  // Before the database was the source of truth, records were kept in this browser.
  const legacyDeviceData = (() => {
    try {
      return localStorage.getItem('mythree_hostel_state_v10')
    } catch {
      return null
    }
  })()

  const downloadLegacyData = () => {
    if (!legacyDeviceData) return
    const blob = new Blob([legacyDeviceData], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'mythree-old-device-data.json'
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleRoomConfig = async () => {
    if (!configRoomId) return
    let done: { type: 'success' | 'info'; title: string; description: string } | null = null
    if (configAction === 'change_type') {
      if (!configNewTypeId) return
      const saved = await run(() => updateRoomConfig(configRoomId, { room_type_id: configNewTypeId }), 'Room not changed')
      if (!saved.ok) return
      const newType = roomTypes.find(rt => rt.id === configNewTypeId)
      done = { type: 'success', title: 'Room type changed', description: `Room ${configRoomNo} → ${newType?.name}. Beds are not added or removed automatically.` }
    } else if (configAction === 'add_bed') {
      const saved = await run(() => addBedToRoom(configRoomId), 'Bed not added')
      if (!saved.ok) return
      done = { type: 'success', title: 'Bed added', description: `New bed added to Room ${configRoomNo}` }
    } else if (configAction === 'remove_bed') {
      if (!configRemoveBedId) {
        addToast({ type: 'error', title: 'Select a bed to remove' })
        return
      }
      const saved = await run(() => removeBedFromRoom(configRemoveBedId), 'Bed not removed')
      if (!saved.ok) return
      done = { type: 'success', title: 'Bed removed', description: `Bed removed from Room ${configRoomNo}` }
    } else if (configAction === 'toggle_ac') {
      const hadAC = acRooms.has(configRoomId)
      const saved = await run(() => toggleRoomAC(configRoomId), 'Room not changed')
      if (!saved.ok) return
      done = { type: hadAC ? 'info' : 'success', title: hadAC ? 'AC removed' : 'AC added', description: `Room ${configRoomNo} is now ${hadAC ? 'Non-AC' : 'AC'}` }
    }
    if (done) addToast(done)
    setRoomConfigDialog(false)
    setConfigRoomId('')
    setConfigRoomNo('')
    setConfigRemoveBedId('')
    setConfigAction('change_type')
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Settings</h1>
        <p className="text-muted-foreground text-sm">Manage hostel configuration</p>
      </div>

      {legacyDeviceData && (
        <Card className="border-amber-300 bg-amber-50">
          <CardContent className="flex flex-col gap-3 p-4 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between sm:p-4">
            <p>
              <span className="font-semibold">Records saved on this device by the old version.</span>{' '}
              The hostel&rsquo;s data now lives in the central database, so these are no longer used. Download a
              copy before clearing this browser if anything was entered here that needs to be re-entered.
            </p>
            <Button variant="outline" size="sm" className="shrink-0" onClick={downloadLegacyData}>
              <Download /> Download copy
            </Button>
          </CardContent>
        </Card>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="rooms">Room Types & Rents</TabsTrigger>
          <TabsTrigger value="room_config">Room Config</TabsTrigger>
          <TabsTrigger value="staff">Staff Accounts</TabsTrigger>
          <TabsTrigger value="checkout_rules">Admission & Checkout Rules</TabsTrigger>
          <TabsTrigger value="qr">QR Code</TabsTrigger>
        </TabsList>

        {/* Room Types & Rents */}
        <TabsContent value="rooms">
          <Card className="mt-4">
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-lg flex items-center gap-2">
                <BedDouble className="h-5 w-5" /> Room Types & Rents
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Type</TableHead>
                      <TableHead>Beds/Room</TableHead>
                      <TableHead>Rent/Head</TableHead>
                      <TableHead>Attached Toilet</TableHead>
                      <TableHead>Rooms</TableHead>
                      <TableHead>Total Beds</TableHead>
                      <TableHead>Occupied</TableHead>
                      <TableHead className="min-w-[120px]">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {roomTypes.map(rt => {
                      const rtRooms = rooms.filter(r => r.room_type_id === rt.id)
                      const rtBeds = beds.filter(b => rtRooms.some(r => r.id === b.room_id))
                      const occupiedBeds = rtBeds.filter(b => b.status === 'occupied').length
                      return (
                        <TableRow key={rt.id}>
                          <TableCell className="font-medium whitespace-nowrap">{rt.name}</TableCell>
                          <TableCell>{rt.beds_per_room}</TableCell>
                          <TableCell className="font-semibold whitespace-nowrap">{formatCurrency(rt.rent_per_head)}</TableCell>
                          <TableCell>{rt.has_attached_toilet ? '✅' : '❌'}</TableCell>
                          <TableCell>{rtRooms.length}</TableCell>
                          <TableCell>{rtBeds.length}</TableCell>
                          <TableCell>
                            <Badge variant={occupiedBeds === rtBeds.length && rtBeds.length > 0 ? 'destructive' : 'outline'}>
                              {occupiedBeds}/{rtBeds.length}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <Button variant="ghost" size="sm" onClick={() => {
                              setEditRentTypeId(rt.id)
                              setEditRentValue(String(rt.rent_per_head))
                              setEditRentDialog(true)
                            }}>
                              <Edit className="h-4 w-4 mr-1" /> Edit Rent
                            </Button>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
              <div className="mt-4 p-4 bg-muted/50 rounded-lg">
                <p className="text-sm"><strong>Total:</strong> {rooms.length} rooms · {beds.length} beds · Full occupancy: {formatCurrency(beds.reduce((s, bed) => {
                  const room = rooms.find(r => r.id === bed.room_id)
                  const rt = roomTypes.find(t => t.id === room?.room_type_id)
                  return s + (rt?.rent_per_head || 0)
                }, 0))}/month</p>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Room Configuration */}
        <TabsContent value="room_config">
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <ArrowRightLeft className="h-5 w-5" /> Room Configuration
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-muted-foreground mb-4">Change room types, add/remove beds, toggle AC for individual rooms.</p>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Room</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Floor</TableHead>
                    <TableHead>Beds</TableHead>
                    <TableHead>AC</TableHead>
                    <TableHead>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pagedRooms.map(room => {
                    const rt = roomTypes.find(r => r.id === room.room_type_id)
                    const roomBeds = beds.filter(b => b.room_id === room.id)
                    const hasAC = acRooms.has(room.id) || ['217', '218', '219'].includes(room.room_no)
                    return (
                      <TableRow key={room.id}>
                        <TableCell className="font-medium">{room.room_no}</TableCell>
                        <TableCell>{rt?.name}</TableCell>
                        <TableCell>{room.floor}</TableCell>
                        <TableCell>
                          <Badge variant="outline">{roomBeds.length} beds</Badge>
                        </TableCell>
                        <TableCell>
                          {hasAC ? (
                            <Badge variant="info" className="gap-1"><Snowflake className="h-3 w-3" />AC</Badge>
                          ) : (
                            <span className="text-muted-foreground text-sm">Non-AC</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <Button variant="ghost" size="sm" onClick={() => {
                            setConfigRoomId(room.id)
                            setConfigRoomNo(room.room_no)
                            setConfigNewTypeId(room.room_type_id)
                            setConfigRemoveBedId('')
                            setRoomConfigDialog(true)
                          }}>
                            <Edit className="h-4 w-4 mr-1" /> Configure
                          </Button>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="flex items-center justify-between mt-4">
                  <p className="text-sm text-muted-foreground">
                    Showing {roomPage * ROOMS_PER_PAGE + 1}–{Math.min((roomPage + 1) * ROOMS_PER_PAGE, rooms.length)} of {rooms.length} rooms
                  </p>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" disabled={roomPage === 0} onClick={() => setRoomPage(p => p - 1)}>
                      <ChevronLeft className="h-4 w-4 mr-1" /> Prev
                    </Button>
                    <Button variant="outline" size="sm" disabled={roomPage >= totalPages - 1} onClick={() => setRoomPage(p => p + 1)}>
                      Next <ChevronRight className="h-4 w-4 ml-1" />
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Staff Accounts */}
        <TabsContent value="staff">
          <Card className="mt-4">
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-lg flex items-center gap-2">
                <Users className="h-5 w-5" /> Staff Accounts
              </CardTitle>
              <Button size="sm" onClick={() => setAddStaffDialog(true)}>
                <Plus className="h-4 w-4 mr-1" /> Add Staff
              </Button>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Signs in with</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Login Access</TableHead>
                    <TableHead>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {staffList.map((staff) => (
                    <TableRow key={staff.user_id}>
                      <TableCell className="font-medium">{staff.name}</TableCell>
                      <TableCell>
                        <div className="flex flex-col">
                          <span className="text-xs font-semibold text-foreground">{staff.email || '—'}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={staff.role === 'admin' ? 'default' : staff.role === 'staff' ? 'secondary' : 'outline'}>
                          {staff.role.replace('_', ' ')}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <span className="inline-flex items-center rounded border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-700">
                          {staff.user_id === profile?.user_id ? 'You' : (staff as StaffProfile & { must_change_password?: boolean }).must_change_password ? 'Must set own password' : 'Active'}
                        </span>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Button variant="ghost" size="sm" onClick={() => openResetPassword(staff)}>
                            <Key className="h-4 w-4 mr-1 text-amber-600" /> Password
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => openEditStaff(staff)}>
                            <Edit className="h-4 w-4 mr-1" /> Edit
                          </Button>
                          {staff.user_id !== profile?.user_id && (
                            <Button variant="ghost" size="icon" className="text-destructive" onClick={() => requestDeleteStaff(staff)} aria-label={`Delete ${staff.name}`}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Checkout Settlement Rules */}
        <TabsContent value="checkout_rules">
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <Settings className="h-5 w-5 text-primary" /> Admission Rules
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p id="require-advance-label" className="text-sm font-semibold">Require Advance Payment on Admission</p>
                  <p id="require-advance-help" className="mt-1 text-xs text-muted-foreground">
                    {requireAdvanceOnAdmission
                      ? 'On: a resident cannot be admitted without an advance amount.'
                      : 'Off: the advance is optional. A resident can be admitted with no advance, and it shows as “No advance taken”.'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={requireAdvanceOnAdmission}
                  aria-labelledby="require-advance-label"
                  aria-describedby="require-advance-help"
                  disabled={busy}
                  onClick={async () => {
                    const next = !requireAdvanceOnAdmission
                    if ((await run(() => setRequireAdvanceOnAdmission(next), 'Setting not changed')).ok) {
                      addToast({
                        type: 'success',
                        title: next ? 'Advance is now required' : 'Advance is now optional',
                        description: next ? 'New admissions need an advance amount.' : 'New admissions can be completed without an advance.',
                      })
                    }
                  }}
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-60 ${
                    requireAdvanceOnAdmission ? 'bg-primary' : 'bg-muted-foreground/30'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                      requireAdvanceOnAdmission ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </CardContent>
          </Card>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <Settings className="h-5 w-5 text-primary" /> Checkout Settlement & Rent Calculation Rules
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              <div>
                <h4 className="text-sm font-semibold mb-1">Rent for the period she leaves in</h4>
                <p className="text-xs text-muted-foreground mb-4">
                  Rent runs from the day of the month a resident joined: joined on the 5th, each rent period is the 5th to
                  the 4th of the next month and the rent is due on the 5th. Every period she has started is charged in
                  full. This rule only decides what she owes for the last period, when she checks out part-way through it.
                </p>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={async () => {
                      if (checkoutRentRule === 'per_day') return
                      if ((await run(() => setCheckoutRentRule('per_day'), 'Rule not changed')).ok) {
                        addToast({ type: 'success', title: 'Rule updated', description: 'The period she leaves in is charged for the days stayed.' })
                      }
                    }}
                    className={`cursor-pointer p-4 rounded-xl border-2 transition-all space-y-2 ${
                      checkoutRentRule === 'per_day'
                        ? 'border-primary bg-primary/5 ring-1 ring-primary'
                        : 'border-muted hover:border-muted-foreground/30'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-sm">Per-Day Pro-Rata (Days Stayed)</span>
                      {checkoutRentRule === 'per_day' && (
                        <Badge variant="default" className="text-[10px]">Active Rule</Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Daily rate = monthly rent / days in the period, multiplied by the days from the start of her last rent period to the checkout date.
                    </p>
                    <div className="text-[11px] font-mono bg-muted/60 p-2 rounded text-muted-foreground">
                      Example: ₹6,500 / 30 days × 12 days = ₹2,600
                    </div>
                  </div>

                  <div
                    role="button"
                    tabIndex={0}
                    onClick={async () => {
                      if (checkoutRentRule === 'full_month') return
                      if ((await run(() => setCheckoutRentRule('full_month'), 'Rule not changed')).ok) {
                        addToast({ type: 'success', title: 'Rule updated', description: 'The period she leaves in is charged in full.' })
                      }
                    }}
                    className={`cursor-pointer p-4 rounded-xl border-2 transition-all space-y-2 ${
                      checkoutRentRule === 'full_month'
                        ? 'border-primary bg-primary/5 ring-1 ring-primary'
                        : 'border-muted hover:border-muted-foreground/30'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-sm">Full Period's Rent</span>
                      {checkoutRentRule === 'full_month' && (
                        <Badge variant="default" className="text-[10px]">Active Rule</Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Charges the whole of her last rent period whichever day she leaves.
                    </p>
                    <div className="text-[11px] font-mono bg-muted/60 p-2 rounded text-muted-foreground">
                      Example: Checking out on 12th = Full ₹6,500 due
                    </div>
                  </div>
                </div>
              </div>

              <div className="p-4 bg-muted/40 rounded-xl border space-y-2 text-xs">
                <h5 className="font-semibold">Automatic Checkout Settlement Posting</h5>
                <ul className="list-disc list-inside space-y-1 text-muted-foreground">
                  <li><strong>Security Deposit:</strong> Held advance is applied against unpaid rent and itemized deductions (damages, store dues).</li>
                  <li><strong>Refunds:</strong> Net positive amounts post automatically as Cash OUT to the Cash Book.</li>
                  <li><strong>Collections:</strong> Net negative amounts post automatically as Cash IN to the Cash Book.</li>
                  <li><strong>Official Receipts:</strong> A sequential numbered receipt (CKR-2026-XXXX) with dual signatures is generated and saved.</li>
                </ul>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* QR Code */}
        <TabsContent value="qr">
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <QrCode className="h-5 w-5" /> Admission QR Code
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col items-center space-y-4">
              <div className="p-8 bg-white rounded-lg border-2 border-dashed">
                <QRCodeSVG value={qrUrl} size={200} />
              </div>
              <p className="text-sm text-muted-foreground text-center max-w-sm">
                Print this QR code and place it at the hostel reception. Applicants scan it to open the admission form.
              </p>
              <p className="text-xs font-mono text-muted-foreground">{qrUrl}</p>
              <div className="flex gap-3">
                <Button variant="outline" onClick={() => {
                  const svg = document.querySelector('.p-8.bg-white svg')
                  if (svg) {
                    const svgData = new XMLSerializer().serializeToString(svg)
                    const canvas = document.createElement('canvas')
                    canvas.width = 400; canvas.height = 400
                    const ctx = canvas.getContext('2d')
                    const img = new Image()
                    img.onload = () => {
                      ctx?.drawImage(img, 0, 0, 400, 400)
                      const a = document.createElement('a')
                      a.download = 'mythree-hostel-qr.png'
                      a.href = canvas.toDataURL('image/png')
                      a.click()
                    }
                    img.src = 'data:image/svg+xml;base64,' + btoa(svgData)
                    addToast({ type: 'success', title: 'QR code downloaded' })
                  }
                }}>
                  <Download className="h-4 w-4 mr-2" /> Download PNG
                </Button>
                <Button onClick={() => window.print()}>
                  <Download className="h-4 w-4 mr-2" /> Print A4 Poster
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Edit Rent Dialog */}
      <Dialog open={editRentDialog} onClose={() => { setEditRentDialog(false); setEditRentTypeId(''); setEditRentValue('') }}>
        <DialogHeader>
          <DialogTitle>Edit Room Rent</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label>Room Type</Label>
            <p className="font-medium mt-1">{roomTypes.find(rt => rt.id === editRentTypeId)?.name}</p>
          </div>
          <div>
            <Label>Current Rent</Label>
            <p className="font-medium mt-1">{formatCurrency(roomTypes.find(rt => rt.id === editRentTypeId)?.rent_per_head || 0)}/head/month</p>
          </div>
          <div>
            <Label>New Rent (₹/head/month) *</Label>
            <Input type="number" value={editRentValue} onChange={(e) => setEditRentValue(e.target.value)} className="mt-1" min={0} />
          </div>
          <div className="p-3 bg-amber-50 rounded-lg text-sm text-amber-800">
            ⚠️ Changing the rent will apply to all new allocations. Existing residents' rents remain unchanged unless updated individually.
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => { setEditRentDialog(false); setEditRentTypeId(''); setEditRentValue('') }}>Cancel</Button>
          <Button onClick={handleEditRent} disabled={!editRentValue}>Update Rent</Button>
        </DialogFooter>
      </Dialog>

      {/* Add Staff Dialog */}
      <Dialog open={addStaffDialog} onClose={() => setAddStaffDialog(false)}>
        <DialogHeader>
          <DialogTitle>Add staff account</DialogTitle>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void handleAddStaff() }} autoComplete="off" noValidate>
          <div>
            <Label htmlFor="staff-new-name">Full name</Label>
            <Input id="staff-new-name" value={newStaffName} onChange={(e) => { setNewStaffName(e.target.value); setStaffFormError('') }} placeholder="e.g. Anjali Nair" className="mt-1 h-11" />
          </div>
          <div>
            <Label htmlFor="staff-new-email">Sign-in email</Label>
            <Input id="staff-new-email" type="email" autoCapitalize="none" value={newStaffEmail} onChange={(e) => { setNewStaffEmail(e.target.value); setStaffFormError('') }} placeholder={`e.g. anjali@${STAFF_EMAIL_DOMAIN}`} className="mt-1 h-11" />
            <p className="mt-1 text-xs text-muted-foreground">
              It does not have to be a real mailbox. A short name such as &ldquo;anjali&rdquo; becomes anjali@{STAFF_EMAIL_DOMAIN}.
            </p>
          </div>
          <div>
            <Label htmlFor="staff-new-password">First password</Label>
            <PasswordField id="staff-new-password" value={newStaffPassword} onChange={(v) => { setNewStaffPassword(v); setStaffFormError('') }} />
            <p className="mt-1 text-xs text-muted-foreground">At least {MIN_PASSWORD_LENGTH} characters. Tell them in person; they must choose their own when they first sign in.</p>
          </div>
          <div>
            <Label htmlFor="staff-new-role">Role</Label>
            <select id="staff-new-role" value={newStaffRole} onChange={(e) => setNewStaffRole(e.target.value as StaffRole)} className="mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">
              <option value="staff">Hostel staff — admissions, rooms, attendance, rent</option>
              <option value="accountant">Accounts — rent, expenses, cash &amp; bank book, capital, GST and reports</option>
              <option value="store_staff">Store staff — store billing and stock only</option>
              <option value="admin">Admin — everything, including reports and settings</option>
            </select>
          </div>
          {staffFormError && <p className="text-sm text-destructive" role="alert">{staffFormError}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAddStaffDialog(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</Button>
          </DialogFooter>
        </form>
      </Dialog>

      {/* Edit Staff Dialog */}
      <Dialog open={editStaffDialog} onClose={() => setEditStaffDialog(false)}>
        <DialogHeader>
          <DialogTitle>Edit staff account</DialogTitle>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void handleEditStaff() }} autoComplete="off" noValidate>
          <div>
            <Label htmlFor="staff-edit-name">Full name</Label>
            <Input id="staff-edit-name" value={editStaffName} onChange={(e) => { setEditStaffName(e.target.value); setStaffFormError('') }} className="mt-1 h-11" />
          </div>
          <div>
            <Label htmlFor="staff-edit-email">Sign-in email</Label>
            <Input id="staff-edit-email" type="email" autoCapitalize="none" value={editStaffEmail} onChange={(e) => { setEditStaffEmail(e.target.value); setStaffFormError('') }} className="mt-1 h-11" />
          </div>
          <div>
            <Label htmlFor="staff-edit-role">Role</Label>
            <select id="staff-edit-role" value={editStaffRole} onChange={(e) => { setEditStaffRole(e.target.value as StaffRole); setStaffFormError('') }} className="mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">
              <option value="staff">Hostel staff</option>
              <option value="accountant">Accounts</option>
              <option value="store_staff">Store staff</option>
              <option value="admin">Admin</option>
            </select>
          </div>
          {staffFormError && <p className="text-sm text-destructive" role="alert">{staffFormError}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditStaffDialog(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</Button>
          </DialogFooter>
        </form>
      </Dialog>

      {/* Reset Password Dialog */}
      <Dialog open={resetPwdDialog} onClose={() => setResetPwdDialog(false)}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Key className="h-5 w-5 text-amber-600" /> Change password
          </DialogTitle>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void handleResetPassword() }} autoComplete="off" noValidate>
          <p className="text-sm text-muted-foreground">
            Set a new password for <span className="font-semibold text-foreground">{resetPwdStaff?.name}</span>{' '}
            (<span className="font-mono">{resetPwdStaff?.email}</span>). The old password stops working immediately.
          </p>
          <div>
            <Label htmlFor="staff-reset-password">New password</Label>
            <PasswordField id="staff-reset-password" value={newPasswordVal} onChange={(v) => { setNewPasswordVal(v); setStaffFormError('') }} />
            <p className="mt-1 text-xs text-muted-foreground">At least {MIN_PASSWORD_LENGTH} characters.</p>
          </div>
          {staffFormError && <p className="text-sm text-destructive" role="alert">{staffFormError}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setResetPwdDialog(false)}>Cancel</Button>
            <Button type="submit" disabled={!newPasswordVal || busy}>{busy ? 'Saving…' : 'Save password'}</Button>
          </DialogFooter>
        </form>
      </Dialog>

      {/* Delete staff confirmation */}
      <Dialog open={!!deleteStaffTarget} onClose={() => setDeleteStaffTarget(null)}>
        <DialogHeader>
          <DialogTitle>Delete {deleteStaffTarget?.name}&rsquo;s account?</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          They will no longer be able to sign in. Records they created stay in the system.
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={() => setDeleteStaffTarget(null)}>Cancel</Button>
          <Button variant="destructive" onClick={confirmDeleteStaff} disabled={busy}>Delete account</Button>
        </DialogFooter>
      </Dialog>

      {/* Room Configuration Dialog */}
      <Dialog open={roomConfigDialog} onClose={() => { setRoomConfigDialog(false); setConfigRoomId(''); setConfigRoomNo('') }}>
        <DialogHeader>
          <DialogTitle>Configure Room {configRoomNo}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label>Action</Label>
            <div className="grid grid-cols-2 gap-2 mt-2">
              {([
                { value: 'change_type' as const, label: '🔄 Change Type', desc: 'Convert to different room type' },
                { value: 'add_bed' as const, label: '➕ Add Bed', desc: 'Add an extra bed' },
                { value: 'remove_bed' as const, label: '➖ Remove Bed', desc: 'Remove a bed' },
                { value: 'toggle_ac' as const, label: '❄️ Toggle AC', desc: acRooms.has(configRoomId) ? 'Remove AC' : 'Add AC' },
              ]).map(({ value, label, desc }) => (
                <label key={value} className={`p-3 border rounded-lg cursor-pointer text-center ${configAction === value ? 'border-primary bg-primary/5' : 'hover:border-primary/50'}`}>
                  <input type="radio" name="configAction" value={value} checked={configAction === value} onChange={() => setConfigAction(value)} className="sr-only" />
                  <p className="font-medium text-sm">{label}</p>
                  <p className="text-xs text-muted-foreground">{desc}</p>
                </label>
              ))}
            </div>
          </div>

          {configAction === 'change_type' && (
            <div>
              <Label>New Room Type *</Label>
              <select value={configNewTypeId} onChange={(e) => setConfigNewTypeId(e.target.value)} className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm mt-1">
                {roomTypes.map(rt => (
                  <option key={rt.id} value={rt.id}>{rt.name} ({rt.beds_per_room} beds, {formatCurrency(rt.rent_per_head)}/head)</option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground mt-2">⚠️ Changing room type will update the bed count and rent. Existing occupants will be notified.</p>
            </div>
          )}

          {configAction === 'remove_bed' && (
            <div>
              <Label>Select Bed to Remove *</Label>
              <select value={configRemoveBedId} onChange={(e) => setConfigRemoveBedId(e.target.value)} className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm mt-1">
                <option value="">Select a bed...</option>
                {beds
                  .filter(b => b.room_id === configRoomId && b.status !== 'occupied')
                  .map(b => (
                    <option key={b.id} value={b.id}>Bed {b.bed_label} ({b.status})</option>
                  ))}
              </select>
              {beds.filter(b => b.room_id === configRoomId && b.status !== 'occupied').length === 0 && (
                <p className="text-xs text-destructive mt-2">No available beds to remove. Occupied beds cannot be removed.</p>
              )}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => { setRoomConfigDialog(false); setConfigRoomId(''); setConfigRoomNo('') }}>Cancel</Button>
          <Button onClick={handleRoomConfig}>Apply Changes</Button>
        </DialogFooter>
      </Dialog>
    </div>
  )
}
