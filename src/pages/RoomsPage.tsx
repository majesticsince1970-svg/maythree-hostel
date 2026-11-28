import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useDemoData } from '@/contexts/DemoDataContext'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn, formatCurrency, formatDate } from '@/lib/utils'
import type { Bed } from '@/types/database'
import { BedDouble, Layers, Snowflake, Phone, MessageCircle, User, Briefcase, LogOut, CalendarCheck, Building2 } from 'lucide-react'

const statusColors: Record<string, string> = {
  available: 'bg-green-100 text-green-800 border-green-300 hover:bg-green-200',
  occupied: 'bg-red-100 text-red-800 border-red-300 hover:bg-red-200',
  reserved: 'bg-yellow-100 text-yellow-800 border-yellow-300 hover:bg-yellow-200',
  maintenance: 'bg-gray-100 text-gray-800 border-gray-300',
}

const statusDots: Record<string, string> = {
  available: 'bg-green-500',
  occupied: 'bg-red-500',
  reserved: 'bg-yellow-500',
  maintenance: 'bg-gray-500',
}

/** AC rooms are charged a flat rate per head (same figure the allocation screen uses). */
const AC_RENT_PER_HEAD = 13000

export function RoomsPage() {
  const { rooms, beds, flats, roomTypes, residents, acRooms } = useDemoData()
  const [, setSearchParams] = useSearchParams()
  const [selectedBed, setSelectedBed] = useState<Bed | null>(null)
  const [filter, setFilter] = useState<string>('all')

  // Group rooms by section
  const floor2Rooms = rooms.filter(r => r.floor === 2 && !r.flat_id).sort((a, b) => a.room_no.localeCompare(b.room_no))
  const floor3Rooms = rooms.filter(r => r.floor === 3 && !r.flat_id).sort((a, b) => a.room_no.localeCompare(b.room_no))
  const flatGroups = flats.map(f => ({
    flat: f,
    rooms: rooms.filter(r => r.flat_id === f.id).sort((a, b) => a.room_no.localeCompare(b.room_no)),
  }))

  const getBedsForRoom = (roomId: string) => {
    let roomBeds = beds.filter(b => b.room_id === roomId)
    if (filter !== 'all') roomBeds = roomBeds.filter(b => b.status === filter)
    // L2: Sort beds alphabetically: A, B, C, D
    return roomBeds.sort((a, b) => a.bed_label.localeCompare(b.bed_label))
  }

  const total = beds.length
  const available = beds.filter(b => b.status === 'available').length
  const occupied = beds.filter(b => b.status === 'occupied').length
  const reserved = beds.filter(b => b.status === 'reserved').length

  const bedResident = selectedBed ? residents.find(r => r.bed_id === selectedBed.id && (r.status === 'active' || r.status === 'notice')) : null
  const bedRoom = selectedBed ? rooms.find(r => r.id === selectedBed.room_id) : null
  const bedRoomType = bedRoom ? roomTypes.find(rt => rt.id === bedRoom.room_type_id) : null
  const bedIsAC = bedRoom ? (acRooms.has(bedRoom.id) || acRooms.has(`room-${bedRoom.room_no}`)) : false

  // Derive rent labels from roomTypes
  const twinRoomType = roomTypes.find(rt => rt.id === 'rt-1')
  const singleRoomType = roomTypes.find(rt => rt.id === 'rt-2')
  const fourSharingRoomType = roomTypes.find(rt => rt.id === 'rt-3')

  // Checking out always goes through the settlement screen, so the advance, dues,
  // cash book entry and receipt are never skipped.
  const startCheckout = () => {
    if (!bedResident) return
    setSelectedBed(null)
    setSearchParams({ tab: 'vacate', resident: bedResident.id })
  }

  const renderBedGrid = (roomsList: typeof rooms) => {
    const visibleRooms = roomsList.filter(room => getBedsForRoom(room.id).length > 0)

    // L3: Show "No beds match" when filter produces no matching beds
    if (visibleRooms.length === 0) {
      return (
        <p className="text-center text-xs text-muted-foreground py-6">
          No beds match the &ldquo;{filter}&rdquo; filter in this section.
        </p>
      )
    }

    return (
      <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-7 lg:grid-cols-10 gap-2">
        {visibleRooms.map((room) => {
          const roomIsAC = acRooms.has(room.id) || acRooms.has(`room-${room.room_no}`)
          return (
            <div key={room.id} className="space-y-1">
              <p className="text-xs font-semibold text-center text-muted-foreground flex items-center justify-center gap-0.5">
                {room.room_no}
                {roomIsAC && <Snowflake className="h-3 w-3 text-blue-500" />}
              </p>
              <div className="flex gap-1 justify-center">
                {getBedsForRoom(room.id).map((bed) => (
                  <button
                    key={bed.id}
                    onClick={() => setSelectedBed(bed)}
                    className={cn(
                      "h-10 w-10 rounded-md text-sm font-bold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 sm:h-9 sm:w-9",
                      statusColors[bed.status]
                    )}
                    aria-label={`Room ${room.room_no}, bed ${bed.bed_label}, ${bed.status}`}
                    title={`Room ${room.room_no} · Bed ${bed.bed_label} · ${bed.status}`}
                  >
                    {bed.bed_label}
                  </button>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold">Bed board</h2>
          <p className="text-sm text-muted-foreground">{total} beds · {available} vacant · {occupied} occupied{reserved > 0 ? ` · ${reserved} reserved` : ''}</p>
        </div>
        <div className="flex items-center gap-2">
          <select aria-label="Show beds" value={filter} onChange={(e) => setFilter(e.target.value)} className="flex h-10 rounded-md border border-input bg-background px-3 py-1 text-sm">
            <option value="all">All Beds</option>
            <option value="available">Available</option>
            <option value="occupied">Occupied</option>
            <option value="reserved">Reserved</option>
            <option value="maintenance">Maintenance</option>
          </select>
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap gap-4 text-sm">
        {Object.entries(statusDots).map(([status, color]) => (
          <div key={status} className="flex items-center gap-2">
            <div className={cn("w-3 h-3 rounded-full", color)} />
            <span className="capitalize">{status}</span>
          </div>
        ))}
        <div className="flex items-center gap-2 ml-4">
          <Snowflake className="h-3 w-3 text-blue-500" />
          <span>AC Room</span>
        </div>
      </div>

      {/* Floor 2 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <Layers className="h-5 w-5" /> Floor 2 — {twinRoomType?.name || 'Twin Sharing'} (201–219)
            <Badge variant="outline" className="ml-auto">{formatCurrency(twinRoomType?.rent_per_head || 8000)}/head</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {renderBedGrid(floor2Rooms)}
        </CardContent>
      </Card>

      {/* Floor 3 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <Layers className="h-5 w-5" /> Floor 3 — {singleRoomType?.name || 'Single Room'} (301–319)
            <Badge variant="outline" className="ml-auto">{formatCurrency(singleRoomType?.rent_per_head || 10000)}/head</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {renderBedGrid(floor3Rooms)}
        </CardContent>
      </Card>

      {/* Flats */}
      {flatGroups.map(({ flat, rooms: flatRooms }) => (
        <Card key={flat.id}>
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <BedDouble className="h-5 w-5" /> Flat {flat.code} ({flat.bhk} BHK)
              <Badge variant="outline" className="ml-auto">{formatCurrency(fourSharingRoomType?.rent_per_head || 7000)}/head</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
              {flatRooms.map((room) => {
                const roomIsAC = acRooms.has(room.id) || acRooms.has(`room-${room.room_no}`)
                return (
                  <div key={room.id} className="space-y-1">
                    <p className="text-xs font-semibold text-center text-muted-foreground flex items-center justify-center gap-0.5">
                      {room.room_no}
                      {roomIsAC && <Snowflake className="h-3 w-3 text-blue-500" />}
                    </p>
                    <div className="flex gap-1 justify-center">
                      {getBedsForRoom(room.id).map((bed) => (
                        <button
                          key={bed.id}
                          onClick={() => setSelectedBed(bed)}
                          className={cn(
                            "w-8 h-8 rounded text-xs font-bold border transition-colors",
                            statusColors[bed.status]
                          )}
                        >
                          {bed.bed_label}
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          </CardContent>
        </Card>
      ))}

      {/* Bed Detail Dialog — Enhanced with full occupant info */}
      <Dialog open={!!selectedBed} onClose={() => setSelectedBed(null)}>
        {selectedBed && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <BedDouble className="h-5 w-5" />
                Room {bedRoom?.room_no || '—'} · Bed {selectedBed.bed_label}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              {/* Room Info */}
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div className="p-3 bg-muted/50 rounded-lg">
                  <p className="text-muted-foreground text-xs">Room Type</p>
                  <p className="font-medium">{bedRoomType?.name || '—'}</p>
                </div>
                <div className="p-3 bg-muted/50 rounded-lg">
                  <p className="text-muted-foreground text-xs">Rent/Head</p>
                  <p className="font-medium">{formatCurrency(bedIsAC ? AC_RENT_PER_HEAD : (bedRoomType?.rent_per_head || 0))}</p>
                </div>
                <div className="p-3 bg-muted/50 rounded-lg">
                  <p className="text-muted-foreground text-xs">Floor</p>
                  <p className="font-medium">{bedRoom?.floor}</p>
                </div>
                <div className="p-3 bg-muted/50 rounded-lg">
                  <p className="text-muted-foreground text-xs">AC Status</p>
                  <p className="font-medium flex items-center gap-1">
                    {bedIsAC ? (
                      <>
                        <Snowflake className="h-3 w-3 text-blue-500" /> AC
                      </>
                    ) : (
                      'Non-AC'
                    )}
                  </p>
                </div>
              </div>

              {/* Bed Status */}
              <div className="flex items-center gap-2">
                <div className={cn("w-3 h-3 rounded-full", statusDots[selectedBed.status])} />
                <Badge variant={selectedBed.status === 'available' ? 'success' : selectedBed.status === 'occupied' ? 'destructive' : 'warning'}>
                  {selectedBed.status}
                </Badge>
              </div>

              {/* Occupant Details — full info */}
              {bedResident && bedResident.application && (
                <div className="border rounded-lg p-4 space-y-3">
                  <h4 className="font-semibold flex items-center gap-2"><User className="h-4 w-4" /> Occupant Details</h4>
                  <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                    <div>
                      <p className="text-muted-foreground">Name</p>
                      <p className="font-semibold text-base">{bedResident.application.full_name}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Phone</p>
                      <p className="font-medium">{bedResident.application.phone}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Occupation</p>
                      <p className="font-medium flex items-center gap-1">
                        <Briefcase className="h-3 w-3" />
                        {bedResident.application.occupation}
                      </p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Institution / Employer</p>
                      <p className="font-medium flex items-center gap-1">
                        <Building2 className="h-3 w-3" />
                        {bedResident.application.institution_or_employer}
                      </p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Check-in Date</p>
                      <p className="font-medium flex items-center gap-1">
                        <CalendarCheck className="h-3 w-3" />
                        {formatDate(bedResident.check_in_date)}
                      </p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Monthly Rent</p>
                      <p className="font-medium">{formatCurrency(bedResident.monthly_rent)}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Deposit Paid</p>
                      <p className="font-medium">{formatCurrency(bedResident.deposit_amount)}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Status</p>
                      <Badge variant={bedResident.status === 'active' ? 'success' : 'warning'}>{bedResident.status}</Badge>
                    </div>
                  </div>

                  {/* Emergency contact */}
                  <div className="border-t pt-2 mt-2">
                    <p className="text-xs text-muted-foreground mb-1">Emergency Contact</p>
                    <p className="text-sm">{bedResident.application.emergency_name} ({bedResident.application.emergency_relation}) — {bedResident.application.emergency_phone}</p>
                  </div>

                  {/* Action buttons */}
                  <div className="flex gap-2 pt-2">
                    <a
                      href={`tel:+91${bedResident.application.phone}`}
                      className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-md border border-input bg-background text-sm font-medium hover:bg-accent"
                    >
                      <Phone className="h-4 w-4" /> Call
                    </a>
                    <a
                      href={`https://wa.me/91${bedResident.application.phone}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-md border border-input bg-background text-sm font-medium hover:bg-accent"
                    >
                      <MessageCircle className="h-4 w-4" /> WhatsApp
                    </a>
                    <Button variant="destructive" className="flex-1" onClick={startCheckout}>
                      <LogOut className="h-4 w-4" /> Check out
                    </Button>
                  </div>
                </div>
              )}

              {/* If available, show ready to assign */}
              {selectedBed.status === 'available' && (
                <div className="p-4 bg-green-50 rounded-lg text-center">
                  <p className="text-green-800 font-medium">Vacant — ready to allocate</p>
                  <p className="text-sm text-green-700 mt-1">Approve an application under New Admissions, then pick this bed.</p>
                </div>
              )}
            </div>
          </>
        )}
      </Dialog>

    </div>
  )
}
