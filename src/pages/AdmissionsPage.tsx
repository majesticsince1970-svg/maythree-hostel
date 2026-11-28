import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useDemoData } from '@/contexts/DemoDataContext'
import { ApplicationsPage } from '@/pages/ApplicationsPage'
import { RoomsPage } from '@/pages/RoomsPage'
import { VacateResidentManager } from '@/components/VacateResidentManager'
import { AdmissionQrCard } from '@/components/AdmissionQrCard'
import { ModuleTabs, PageHeader, type ModuleTab } from '@/components/ModuleTabs'
import { Button } from '@/components/ui/button'
import { ClipboardList, BedDouble, UserMinus, QrCode, ExternalLink, Copy, Check } from 'lucide-react'
import { useToast } from '@/components/ui/toast'

const TAB_VALUES = ['applications', 'rooms', 'vacate', 'qr']

export function AdmissionsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const { addToast } = useToast()
  const { applications } = useDemoData()
  const requestedTab = searchParams.get('tab') || 'applications'
  const currentTab = TAB_VALUES.includes(requestedTab) ? requestedTab : 'applications'
  const [copied, setCopied] = useState(false)

  const pendingVerificationCount = applications.filter(
    a => a.status === 'pending_approval' || a.status === 'submitted' || a.status === 'under_review'
  ).length

  const publicApplyUrl = `${window.location.origin}/apply`

  const tabs: ModuleTab[] = [
    { value: 'applications', label: 'New Admissions', icon: ClipboardList, badge: pendingVerificationCount },
    { value: 'rooms', label: 'Bed Board', icon: BedDouble },
    { value: 'vacate', label: 'Vacate Resident', icon: UserMinus },
    { value: 'qr', label: 'QR Form', icon: QrCode },
  ]

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(publicApplyUrl)
      setCopied(true)
      addToast({ type: 'success', title: 'Link copied', description: 'Share it with applicants on WhatsApp or SMS.' })
      setTimeout(() => setCopied(false), 2000)
    } catch {
      addToast({ type: 'error', title: 'Could not copy', description: `Copy it manually: ${publicApplyUrl}` })
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Admissions & Rooms"
        description="Review applications, allocate beds and check residents out"
        icon={BedDouble}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={handleCopyLink}>
              {copied ? <Check className="text-green-600" /> : <Copy />}
              {copied ? 'Copied' : 'Copy form link'}
            </Button>
            <Button size="sm" onClick={() => window.open('/apply', '_blank', 'noopener')}>
              <ExternalLink />
              Open form
            </Button>
          </>
        }
      />

      <ModuleTabs
        label="Admissions sections"
        tabs={tabs}
        value={currentTab}
        onChange={(tab) => setSearchParams({ tab })}
      />

      {currentTab === 'applications' && <ApplicationsPage />}
      {currentTab === 'rooms' && <RoomsPage />}
      {currentTab === 'vacate' && <VacateResidentManager />}
      {currentTab === 'qr' && <AdmissionQrCard />}
    </div>
  )
}
