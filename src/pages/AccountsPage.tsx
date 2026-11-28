import { useSearchParams } from 'react-router-dom'
import { PaymentsPage } from '@/pages/PaymentsPage'
import { ExpensesPage } from '@/pages/ExpensesPage'
import { CashPage } from '@/pages/CashPage'
import { ModuleTabs, PageHeader, type ModuleTab } from '@/components/ModuleTabs'
import { Landmark, CreditCard, Receipt, Wallet } from 'lucide-react'

const tabs: ModuleTab[] = [
  { value: 'payments', label: 'Rent Collection', icon: CreditCard },
  { value: 'expenses', label: 'Expenses', icon: Receipt },
  { value: 'cash', label: 'Cash & Bank Book', icon: Wallet },
]

export function AccountsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedTab = searchParams.get('tab') || 'payments'
  const currentTab = tabs.some(t => t.value === requestedTab) ? requestedTab : 'payments'

  return (
    <div className="space-y-5">
      <PageHeader
        title="Accounts"
        description="Rent collection, hostel expenses, cash, bank and UPI balances"
        icon={Landmark}
      />

      <ModuleTabs
        label="Accounts sections"
        tabs={tabs}
        value={currentTab}
        onChange={(tab) => setSearchParams({ tab })}
      />

      {currentTab === 'payments' && <PaymentsPage />}
      {currentTab === 'expenses' && <ExpensesPage />}
      {currentTab === 'cash' && <CashPage />}
    </div>
  )
}
