import { useEffect, useMemo, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { useQuery } from '@tanstack/react-query'
import { addApplicationDocument, fetchPublicRoomOptions, submitApplication } from '@/lib/api'
import { cn, formatCurrency, formatDate, todayIST } from '@/lib/utils'
import { BRAND } from '@/lib/brandConfig'
import { MythreeLogo } from '@/components/MythreeLogo'
import { ChevronLeft, ChevronRight, Upload, CheckCircle, Loader2, AlertCircle, Snowflake, FileText, X } from 'lucide-react'
import imageCompression from 'browser-image-compression'

const MAX_FILE_BYTES = 5 * 1024 * 1024
const MIN_AGE_YEARS = 16
const DRAFT_KEY = 'mythree_apply_draft_v1'
const SELECT_CLASS = 'mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

async function fileToDataUri(file: File): Promise<string> {
  let fileToRead = file
  if (file.type.startsWith('image/')) {
    try {
      fileToRead = await imageCompression(file, {
        maxSizeMB: 0.15,
        maxWidthOrHeight: 1200,
        useWebWorker: true,
      })
    } catch {
      fileToRead = file
    }
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(fileToRead)
  })
}

/** Latest date of birth that makes the applicant at least MIN_AGE_YEARS old today (hostel time). */
function latestAllowedDob(): string {
  const [y, m, d] = todayIST().split('-')
  return `${Number(y) - MIN_AGE_YEARS}-${m}-${d}`
}

const mobileNumber = (message: string) =>
  z.string().trim().regex(/^[6-9]\d{9}$/, message)

const personalSchema = z.object({
  full_name: z.string().trim().min(2, 'Enter your full name').max(80, 'Name is too long'),
  dob: z.string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose your date of birth')
    .refine(val => val >= '1930-01-01', 'Check the year of birth')
    .refine(val => val <= latestAllowedDob(), `You must be at least ${MIN_AGE_YEARS} years old to apply`),
  phone: mobileNumber('Enter your 10-digit mobile number (without +91)'),
  email: z.string().trim().refine(val => val === '' || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(val), 'Enter a valid email, or leave it blank').optional(),
  room_choice: z.string().min(1, 'Choose the room you would like'),
})

const addressSchema = z.object({
  permanent_address: z.string().trim().min(10, 'Enter your full home address with PIN code').max(300, 'Address is too long'),
  occupation: z.string().min(2, 'Choose your occupation'),
  institution_or_employer: z.string().trim().min(2, 'Enter your college or workplace'),
  id_proof_type: z.string().min(1, 'Choose the ID you will submit'),
  id_proof_no: z.string().trim().min(4, 'Enter the number on your ID'),
}).superRefine((data, ctx) => {
  const type = data.id_proof_type.toLowerCase()
  const no = data.id_proof_no.trim()
  if (type.includes('aadhaar')) {
    if (!/^\d{12}$/.test(no.replace(/\s+/g, ''))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['id_proof_no'], message: 'Aadhaar number has 12 digits' })
    }
  } else if (type.includes('pan')) {
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/i.test(no)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['id_proof_no'], message: 'PAN looks like ABCDE1234F' })
    }
  }
})

const emergencySchema = z.object({
  emergency_name: z.string().trim().min(2, 'Enter the name of a parent or guardian'),
  emergency_relation: z.string().min(2, 'Choose how they are related to you'),
  emergency_phone: mobileNumber('Enter their 10-digit mobile number'),
})

type PersonalData = z.infer<typeof personalSchema>
type AddressData = z.infer<typeof addressSchema>
type EmergencyData = z.infer<typeof emergencySchema>
type UploadKey = 'photo' | 'id_proof' | 'certificate'

interface Draft {
  personal?: Partial<PersonalData>
  address?: Partial<AddressData>
  emergency?: Partial<EmergencyData>
}

// Phones often reload the tab after the camera opens; keep what was typed for this browser session.
function readDraft(): Draft {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY)
    return raw ? (JSON.parse(raw) as Draft) : {}
  } catch {
    return {}
  }
}

function writeDraft(draft: Draft): void {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft))
  } catch {
    // session storage unavailable: the form still works, it just cannot survive a reload
  }
}

function FieldError({ message }: { message?: string }) {
  if (!message) return null
  return <p className="mt-1 text-xs text-destructive" role="alert">{message}</p>
}

const STEPS = ['You', 'Address', 'Family', 'Documents', 'Review']

const UPLOADS: Array<{ key: UploadKey; label: string; hint: string; accept: string; required: boolean }> = [
  { key: 'photo', label: 'Your photo', hint: 'A clear, recent photo of your face', accept: 'image/*', required: true },
  { key: 'id_proof', label: 'ID proof', hint: 'Photo or PDF of the ID you entered', accept: 'image/*,application/pdf', required: true },
  { key: 'certificate', label: 'College / work certificate', hint: 'Optional', accept: 'image/*,application/pdf', required: false },
]

export function ApplyPage() {
  const draft = useMemo(readDraft, [])
  const [step, setStep] = useState(1)
  const [documents, setDocuments] = useState<Partial<Record<UploadKey, File>>>({})
  const [uploadErrors, setUploadErrors] = useState<Partial<Record<UploadKey, string>>>({})
  const [agreed, setAgreed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [samePhoneAcknowledged, setSamePhoneAcknowledged] = useState(false)
  const roomOptionsQuery = useQuery({ queryKey: ['public-room-options'], queryFn: fetchPublicRoomOptions, staleTime: 60_000, retry: 2 })
  const navigate = useNavigate()
  const topRef = useRef<HTMLDivElement>(null)

  const personalForm = useForm<PersonalData>({
    resolver: zodResolver(personalSchema),
    defaultValues: { full_name: '', dob: '', phone: '', email: '', room_choice: '', ...draft.personal },
  })

  const addressForm = useForm<AddressData>({
    resolver: zodResolver(addressSchema),
    defaultValues: { permanent_address: '', occupation: '', institution_or_employer: '', id_proof_type: '', id_proof_no: '', ...draft.address },
  })

  const emergencyForm = useForm<EmergencyData>({
    resolver: zodResolver(emergencySchema),
    defaultValues: { emergency_name: '', emergency_relation: '', emergency_phone: '', ...draft.emergency },
  })

  // Save the typed answers as the applicant goes (uploaded files cannot be saved this way)
  useEffect(() => {
    const save = () => writeDraft({
      personal: personalForm.getValues(),
      address: addressForm.getValues(),
      emergency: emergencyForm.getValues(),
    })
    const subscriptions = [personalForm.watch(save), addressForm.watch(save), emergencyForm.watch(save)]
    return () => subscriptions.forEach(sub => sub.unsubscribe())
  }, [personalForm, addressForm, emergencyForm])

  // Each step starts at the top of the page
  useEffect(() => {
    topRef.current?.scrollIntoView({ block: 'start' })
  }, [step])

  // One choice per room kind; the value carries both the room type and whether it is AC
  const roomChoices = useMemo(() => (roomOptionsQuery.data || []).map((opt) => ({
    value: `${opt.room_type_id}|${opt.has_ac ? 'yes' : 'no'}`,
    title: opt.room_type,
    hasAC: opt.has_ac,
    rent: Number(opt.rent_per_head),
    full: Number(opt.beds_available) === 0,
  })), [roomOptionsQuery.data])

  const personal = personalForm.watch()
  const address = addressForm.watch()
  const emergency = emergencyForm.watch()
  const chosenRoom = roomChoices.find(c => c.value === personal.room_choice)
  const phonesMatch = !!emergency.emergency_phone && emergency.emergency_phone === personal.phone

  const handleFile = (key: UploadKey, file: File | undefined) => {
    if (!file) return
    const isAllowed = file.type.startsWith('image/') || (key !== 'photo' && file.type === 'application/pdf')
    if (!isAllowed) {
      setUploadErrors(prev => ({ ...prev, [key]: key === 'photo' ? 'Choose an image file (JPG or PNG).' : 'Choose an image or a PDF file.' }))
      return
    }
    // Photos are shrunk before sending; PDFs are sent as they are, so they must be small
    if (!file.type.startsWith('image/') && file.size > MAX_FILE_BYTES) {
      setUploadErrors(prev => ({ ...prev, [key]: 'This PDF is larger than 5 MB. Upload a smaller file or a photo of the document.' }))
      return
    }
    if (file.size > 20 * 1024 * 1024) {
      setUploadErrors(prev => ({ ...prev, [key]: 'This file is too large. Choose one under 20 MB.' }))
      return
    }
    setUploadErrors(prev => ({ ...prev, [key]: undefined }))
    setDocuments(prev => ({ ...prev, [key]: file }))
  }

  const handleNext = async () => {
    setSubmitError('')
    // handleSubmit (rather than trigger) marks the form as submitted, so an error message
    // disappears as soon as the applicant corrects that field.
    if (step === 1) {
      await personalForm.handleSubmit(() => setStep(2))()
    } else if (step === 2) {
      await addressForm.handleSubmit(() => setStep(3))()
    } else if (step === 3) {
      await emergencyForm.handleSubmit(() => {
        // The emergency contact should be someone else; ask once, then let the applicant decide
        if (phonesMatch && !samePhoneAcknowledged) {
          setSamePhoneAcknowledged(true)
          return
        }
        setStep(4)
      })()
    } else if (step === 4) {
      const missing: Partial<Record<UploadKey, string>> = {}
      for (const upload of UPLOADS) {
        if (upload.required && !documents[upload.key]) missing[upload.key] = `Please add ${upload.label.toLowerCase()}.`
      }
      if (Object.keys(missing).length > 0) {
        setUploadErrors(prev => ({ ...prev, ...missing }))
        return
      }
      setStep(5)
    }
  }

  const handleSubmit = async () => {
    if (!agreed || submitting) return
    const [personalOk, addressOk, emergencyOk] = await Promise.all([
      personalForm.trigger(), addressForm.trigger(), emergencyForm.trigger(),
    ])
    if (!personalOk) { setStep(1); return }
    if (!addressOk) { setStep(2); return }
    if (!emergencyOk) { setStep(3); return }

    setSubmitting(true)
    setSubmitError('')
    try {
      const personalData = personalForm.getValues()
      const addressData = addressForm.getValues()
      const emergencyData = emergencyForm.getValues()
      const [roomTypeId, acChoice] = personalData.room_choice.split('|')

      const app = await submitApplication({
        full_name: personalData.full_name.trim(),
        dob: personalData.dob,
        phone: personalData.phone.trim(),
        email: personalData.email?.trim() || null,
        permanent_address: addressData.permanent_address.trim(),
        occupation: addressData.occupation,
        institution_or_employer: addressData.institution_or_employer.trim(),
        id_proof_type: addressData.id_proof_type,
        id_proof_no: addressData.id_proof_no.trim().toUpperCase(),
        emergency_name: emergencyData.emergency_name.trim(),
        emergency_relation: emergencyData.emergency_relation,
        emergency_phone: emergencyData.emergency_phone.trim(),
        preferred_room_type_id: roomTypeId || null,
        preferred_ac: acChoice === 'yes' ? 'yes' : 'no',
      })

      // The application is now safely with the hostel. Files follow one by one; if one fails the
      // applicant is told to bring it along rather than being asked to fill everything in again.
      const failedUploads: string[] = []
      for (const upload of UPLOADS) {
        const file = documents[upload.key]
        if (!file) continue
        try {
          await addApplicationDocument(app.id, upload.key, await fileToDataUri(file))
        } catch (uploadError) {
          console.warn('[PublicAdmission] Document upload failed:', upload.key, uploadError)
          failedUploads.push(upload.label.toLowerCase())
        }
      }

      try { sessionStorage.removeItem(DRAFT_KEY) } catch { /* nothing to clear */ }
      navigate('/apply/done', {
        replace: true,
        state: { refNo: app.ref_no, name: personalData.full_name.trim(), phone: personalData.phone, missingDocuments: failedUploads },
      })
    } catch (err) {
      console.error('[PublicAdmission] Form submission failed:', err)
      setSubmitError(
        err instanceof Error && err.message
          ? err.message
          : 'Your application could not be sent. Please check your internet connection and try again.'
      )
    } finally {
      setSubmitting(false)
    }
  }

  const pErr = personalForm.formState.errors
  const aErr = addressForm.formState.errors
  const eErr = emergencyForm.formState.errors

  return (
    <div className="min-h-screen bg-gradient-to-b from-primary/5 to-app">
      <div ref={topRef} className="mx-auto max-w-lg px-4 pb-28 pt-6">
        {/* Header */}
        <header className="mb-5 text-center">
          <div className="mb-2 flex justify-center">
            <MythreeLogo variant="full" size="md" color="#10375C" />
          </div>
          <h1 className="text-lg font-bold">Admission application</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">{BRAND.address.full}</p>
        </header>

        {/* Progress */}
        <ol className="mb-5 flex items-start justify-between" aria-label="Application steps">
          {STEPS.map((label, i) => {
            const number = i + 1
            const done = number < step
            const current = number === step
            return (
              <li key={label} className="flex flex-1 flex-col items-center gap-1" aria-current={current ? 'step' : undefined}>
                <div className="flex w-full items-center">
                  <span className={cn("h-0.5 flex-1", i === 0 ? 'bg-transparent' : done || current ? 'bg-primary' : 'bg-muted')} />
                  <span className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                    done || current ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
                    current && 'ring-4 ring-primary/20'
                  )}>
                    {done ? <CheckCircle className="h-4 w-4" /> : number}
                  </span>
                  <span className={cn("h-0.5 flex-1", i === STEPS.length - 1 ? 'bg-transparent' : done ? 'bg-primary' : 'bg-muted')} />
                </div>
                <span className={cn("text-[11px]", current ? 'font-semibold text-foreground' : 'text-muted-foreground')}>{label}</span>
              </li>
            )
          })}
        </ol>

        {/* Step 1: Personal */}
        {step === 1 && (
          <Card>
            <CardHeader>
              <CardTitle>About you</CardTitle>
              <CardDescription>Step 1 of 5 · takes about 5 minutes in total</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label htmlFor="full_name">Full name</Label>
                <Input id="full_name" autoComplete="name" {...personalForm.register('full_name')} placeholder="As on your ID" className="mt-1 h-11" />
                <FieldError message={pErr.full_name?.message} />
              </div>
              <div>
                <Label htmlFor="dob">Date of birth</Label>
                <Input id="dob" type="date" autoComplete="bday" max={latestAllowedDob()} min="1930-01-01" {...personalForm.register('dob')} className="mt-1 h-11" />
                <FieldError message={pErr.dob?.message} />
              </div>
              <div>
                <Label htmlFor="phone">Mobile number</Label>
                <div className="mt-1 flex">
                  <span className="flex h-11 items-center rounded-l-md border border-r-0 border-input bg-muted px-3 text-sm text-muted-foreground">+91</span>
                  <Input
                    id="phone"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel-national"
                    {...personalForm.register('phone', { setValueAs: (v: string) => String(v || '').replace(/\D/g, '').slice(-10) })}
                    placeholder="10-digit number"
                    className="h-11 rounded-l-none"
                  />
                </div>
                <FieldError message={pErr.phone?.message} />
              </div>
              <div>
                <Label htmlFor="email">Email (optional)</Label>
                <Input id="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" {...personalForm.register('email')} placeholder="you@example.com" className="mt-1 h-11" />
                <FieldError message={pErr.email?.message} />
              </div>
              <fieldset>
                <legend className="text-sm font-medium">Which room would you like?</legend>
                <div className="mt-2 space-y-2">
                  {roomOptionsQuery.isPending && (
                    <p className="flex items-center gap-2 rounded-lg border p-3 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" /> Loading rooms…
                    </p>
                  )}
                  {roomOptionsQuery.isError && (
                    <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive" role="alert">
                      Could not load the room list. Check your internet connection.
                      <button type="button" onClick={() => roomOptionsQuery.refetch()} className="ml-2 font-semibold underline">Try again</button>
                    </div>
                  )}
                  {roomChoices.map((choice) => {
                    const selected = personal.room_choice === choice.value
                    return (
                      <label
                        key={choice.value}
                        className={cn(
                          "flex min-h-[56px] cursor-pointer items-center justify-between gap-3 rounded-lg border p-3 transition-colors",
                          selected ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:border-primary/50'
                        )}
                      >
                        <span className="flex items-center gap-3">
                          <input type="radio" {...personalForm.register('room_choice')} value={choice.value} className="h-4 w-4 accent-[#10375C]" />
                          <span>
                            <span className="block text-sm font-medium">{choice.title}</span>
                            <span className="flex items-center gap-1 text-xs text-muted-foreground">
                              {choice.hasAC ? <><Snowflake className="h-3 w-3 text-blue-500" /> Air-conditioned</> : 'Non-AC'}
                              {choice.full && <span className="ml-1 font-medium text-amber-700">· currently full, waiting list</span>}
                            </span>
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block font-semibold text-primary">{formatCurrency(choice.rent)}</span>
                          <span className="block text-[11px] text-muted-foreground">per month</span>
                        </span>
                      </label>
                    )
                  })}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">Rooms are allotted subject to availability when your application is approved.</p>
                <FieldError message={pErr.room_choice?.message} />
              </fieldset>
            </CardContent>
          </Card>
        )}

        {/* Step 2: Address */}
        {step === 2 && (
          <Card>
            <CardHeader>
              <CardTitle>Address & occupation</CardTitle>
              <CardDescription>Step 2 of 5</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label htmlFor="permanent_address">Permanent home address</Label>
                <Textarea id="permanent_address" autoComplete="street-address" {...addressForm.register('permanent_address')} placeholder="House, street, town, district, PIN code" className="mt-1" rows={3} />
                <FieldError message={aErr.permanent_address?.message} />
              </div>
              <div>
                <Label htmlFor="occupation">Occupation</Label>
                <select id="occupation" {...addressForm.register('occupation')} className={SELECT_CLASS}>
                  <option value="">Select…</option>
                  <option value="Student">Student</option>
                  <option value="Working Professional">Working professional</option>
                  <option value="Other">Other</option>
                </select>
                <FieldError message={aErr.occupation?.message} />
              </div>
              <div>
                <Label htmlFor="institution_or_employer">College or workplace</Label>
                <Input id="institution_or_employer" autoComplete="organization" {...addressForm.register('institution_or_employer')} placeholder="Name of your college or company" className="mt-1 h-11" />
                <FieldError message={aErr.institution_or_employer?.message} />
              </div>
              <div>
                <Label htmlFor="id_proof_type">ID proof</Label>
                <select id="id_proof_type" {...addressForm.register('id_proof_type')} className={SELECT_CLASS}>
                  <option value="">Select the ID you will submit…</option>
                  <option value="Aadhaar">Aadhaar card</option>
                  <option value="PAN">PAN card</option>
                  <option value="Passport">Passport</option>
                  <option value="Voter ID">Voter ID</option>
                  <option value="Driving License">Driving licence</option>
                </select>
                <FieldError message={aErr.id_proof_type?.message} />
              </div>
              <div>
                <Label htmlFor="id_proof_no">ID number</Label>
                <Input
                  id="id_proof_no"
                  autoCapitalize="characters"
                  autoComplete="off"
                  inputMode={address.id_proof_type === 'Aadhaar' ? 'numeric' : 'text'}
                  {...addressForm.register('id_proof_no')}
                  placeholder={address.id_proof_type === 'Aadhaar' ? '12-digit Aadhaar number' : 'Number printed on the ID'}
                  className="mt-1 h-11"
                />
                <FieldError message={aErr.id_proof_no?.message} />
              </div>
            </CardContent>
          </Card>
        )}

        {/* Step 3: Emergency */}
        {step === 3 && (
          <Card>
            <CardHeader>
              <CardTitle>Family contact</CardTitle>
              <CardDescription>Step 3 of 5 · someone we can call in an emergency</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label htmlFor="emergency_name">Their name</Label>
                <Input id="emergency_name" {...emergencyForm.register('emergency_name')} placeholder="Parent or guardian" className="mt-1 h-11" />
                <FieldError message={eErr.emergency_name?.message} />
              </div>
              <div>
                <Label htmlFor="emergency_relation">Relation to you</Label>
                <select id="emergency_relation" {...emergencyForm.register('emergency_relation')} className={SELECT_CLASS}>
                  <option value="">Select…</option>
                  <option value="Father">Father</option>
                  <option value="Mother">Mother</option>
                  <option value="Guardian">Guardian</option>
                  <option value="Spouse">Spouse</option>
                  <option value="Sibling">Sibling</option>
                  <option value="Other">Other</option>
                </select>
                <FieldError message={eErr.emergency_relation?.message} />
              </div>
              <div>
                <Label htmlFor="emergency_phone">Their mobile number</Label>
                <div className="mt-1 flex">
                  <span className="flex h-11 items-center rounded-l-md border border-r-0 border-input bg-muted px-3 text-sm text-muted-foreground">+91</span>
                  <Input
                    id="emergency_phone"
                    type="tel"
                    inputMode="numeric"
                    {...emergencyForm.register('emergency_phone', {
                      setValueAs: (v: string) => String(v || '').replace(/\D/g, '').slice(-10),
                      onChange: () => setSamePhoneAcknowledged(false),
                    })}
                    placeholder="10-digit number"
                    className="h-11 rounded-l-none"
                  />
                </div>
                <FieldError message={eErr.emergency_phone?.message} />
                {phonesMatch && samePhoneAcknowledged && (
                  <p className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900" role="alert">
                    This is the same as your own number. It is better to give a family member&rsquo;s number.
                    Change it, or tap Next again to continue anyway.
                  </p>
                )}
              </div>
            </CardContent>
          </Card>
        )}

        {/* Step 4: Documents */}
        {step === 4 && (
          <Card>
            <CardHeader>
              <CardTitle>Documents</CardTitle>
              <CardDescription>Step 4 of 5 · take a photo or choose a file (JPG, PNG or PDF)</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {UPLOADS.map(({ key, label, hint, accept, required }) => {
                const file = documents[key]
                const inputId = `upload-${key}`
                return (
                  <div key={key}>
                    <Label htmlFor={inputId}>{label}{required ? '' : ' (optional)'}</Label>
                    <div className={cn(
                      "mt-1 flex items-center gap-3 rounded-lg border-2 border-dashed p-3 transition-colors",
                      file ? 'border-primary bg-primary/5' : uploadErrors[key] ? 'border-destructive/60' : 'border-input'
                    )}>
                      <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg", file ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}>
                        {file ? <FileText className="h-5 w-5" /> : <Upload className="h-5 w-5" />}
                      </span>
                      <label htmlFor={inputId} className="min-w-0 flex-1 cursor-pointer">
                        <span className="block truncate text-sm font-medium">{file ? file.name : 'Tap to add'}</span>
                        <span className="block text-xs text-muted-foreground">
                          {file ? `${(file.size / 1024 / 1024).toFixed(1)} MB · tap to change` : hint}
                        </span>
                      </label>
                      {file && (
                        <button
                          type="button"
                          onClick={() => setDocuments(prev => ({ ...prev, [key]: undefined }))}
                          aria-label={`Remove ${label}`}
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      )}
                      <input
                        id={inputId}
                        type="file"
                        accept={accept}
                        className="sr-only"
                        onChange={(e) => {
                          handleFile(key, e.target.files?.[0])
                          e.target.value = ''
                        }}
                      />
                    </div>
                    <FieldError message={uploadErrors[key]} />
                  </div>
                )
              })}
            </CardContent>
          </Card>
        )}

        {/* Step 5: Review */}
        {step === 5 && (
          <Card>
            <CardHeader>
              <CardTitle>Check and submit</CardTitle>
              <CardDescription>Step 5 of 5 · go back to correct anything that is wrong</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {([
                {
                  title: 'About you', goTo: 1, rows: [
                    ['Name', personal.full_name],
                    ['Date of birth', formatDate(personal.dob)],
                    ['Mobile', `+91 ${personal.phone}`],
                    ...(personal.email ? [['Email', personal.email]] : []),
                    ['Room', chosenRoom ? `${chosenRoom.title} · ${chosenRoom.hasAC ? 'AC' : 'Non-AC'} · ${formatCurrency(chosenRoom.rent)}/month` : '—'],
                  ],
                },
                {
                  title: 'Address & occupation', goTo: 2, rows: [
                    ['Address', address.permanent_address],
                    ['Occupation', address.occupation],
                    ['College / workplace', address.institution_or_employer],
                    ['ID proof', `${address.id_proof_type} · ${address.id_proof_no}`],
                  ],
                },
                {
                  title: 'Family contact', goTo: 3, rows: [
                    ['Name', `${emergency.emergency_name} (${emergency.emergency_relation})`],
                    ['Mobile', `+91 ${emergency.emergency_phone}`],
                  ],
                },
                {
                  title: 'Documents', goTo: 4, rows: UPLOADS
                    .filter(u => u.required || documents[u.key])
                    .map(u => [u.label, documents[u.key]?.name || 'Not added']),
                },
              ] as Array<{ title: string; goTo: number; rows: string[][] }>).map(section => (
                <section key={section.title} className="rounded-lg border bg-muted/40 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-primary">{section.title}</h3>
                    <button type="button" onClick={() => setStep(section.goTo)} className="rounded px-2 py-1 text-xs font-semibold text-primary underline-offset-2 hover:underline">
                      Edit
                    </button>
                  </div>
                  <dl className="space-y-1.5 text-sm">
                    {section.rows.map(([term, value]) => (
                      <div key={term} className="grid grid-cols-[7.5rem_1fr] gap-2">
                        <dt className="text-muted-foreground">{term}</dt>
                        <dd className="min-w-0 break-words font-medium">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}

              <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-[#10375C]" />
                <span className="text-sm text-muted-foreground">
                  I confirm these details are correct, and I agree to {BRAND.name} storing and using them for
                  admission and hostel management.
                </span>
              </label>

              {submitError && (
                <div className="flex items-start gap-2.5 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive" role="alert">
                  <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
                  <div>
                    <p className="font-semibold">Not submitted yet</p>
                    <p>{submitError}</p>
                    <p className="mt-1 text-xs">Your answers are still here. You can also call the hostel on {BRAND.contacts.phone1}.</p>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        <p className="mt-4 text-center text-xs text-muted-foreground">
          Need help? Call {BRAND.contacts.phoneFormatted}
        </p>
      </div>

      {/* Navigation: fixed at the bottom so it is always within thumb reach */}
      <div className="fixed inset-x-0 bottom-0 border-t bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
        <div className="mx-auto flex max-w-lg items-center gap-3 px-4 py-3">
          {step > 1 && (
            <Button variant="outline" className="h-12" onClick={() => { setSubmitError(''); setStep(step - 1) }} disabled={submitting}>
              <ChevronLeft /> Back
            </Button>
          )}
          {step < 5 ? (
            <Button onClick={handleNext} className="h-12 flex-1 text-base">
              Next <ChevronRight />
            </Button>
          ) : (
            <Button onClick={handleSubmit} disabled={!agreed || submitting} className="h-12 flex-1 text-base">
              {submitting && <Loader2 className="animate-spin" />}
              {submitting ? 'Sending…' : 'Submit application'}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
