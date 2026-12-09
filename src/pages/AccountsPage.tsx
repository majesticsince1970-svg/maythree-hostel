import { useSearchParams } from 'react-router-dom'
import { PaymentsPage } from '@/pages/PaymentsPage'
import { ExpensesPage } from '@/pages/ExpensesPage'
import { CashPage } from '@/pages/CashPage'
import { CapitalPage } from '@/pages/CapitalPage'
import { GstPage } from '@/pages/GstPage'
import { ChartOfAccountsPage } from '@/pages/ChartOfAccountsPage'
import { JournalPage } from '@/pages/JournalPage'
import { BooksPage } from '@/pages/BooksPage'
import { useAuth } from '@/contexts/AuthContext'
import { ModuleTabs, PageHeader, type ModuleTab } from '@/components/ModuleTabs'
import { Landmark, CreditCard, Receipt, Wallet, HandCoins, Percent, ListTree, BookOpenText, CalendarCheck } from 'lucide-react'

const baseTabs: ModuleTab[] = [
  { value: 'payments', label: 'Rent Collection', icon: CreditCard },
  { value: 'expenses', label: 'Expenses', icon: Receipt },
  { value: 'cash', label: 'Cash & Bank Book', icon: Wallet },
]
// Capital, loans, GST and the account books belong to the accounts department (and the admin)
const accountsTabs: ModuleTab[] = [
  { value: 'capital', label: 'Capital & Loans', icon: HandCoins },
  { value: 'gst', label: 'GST', icon: Percent },
  { value: 'chart', label: 'Chart of Accounts', icon: ListTree },
  { value: 'journal', label: 'Journal', icon: BookOpenText },
  { value: 'books', label: 'Opening & Year-End', icon: CalendarCheck },
]

export function AccountsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const { isAccounts } = useAuth()
  const tabs = isAccounts ? [...baseTabs, ...accountsTabs] : baseTabs
  const requestedTab = searchParams.get('tab') || 'payments'
  const currentTab = tabs.some(t => t.value === requestedTab) ? requestedTab : 'payments'

  return (
    <div className="space-y-5">
      <PageHeader
        title="Accounts"
        description={isAccounts ? 'Rent collection, expenses, cash and bank, capital, loans, GST and the account books' : 'Rent collection, hostel expenses, cash, bank and UPI balances'}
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
      {currentTab === 'capital' && <CapitalPage />}
      {currentTab === 'gst' && <GstPage />}
      {currentTab === 'chart' && <ChartOfAccountsPage />}
      {currentTab === 'journal' && <JournalPage />}
      {currentTab === 'books' && <BooksPage />}
    </div>
  )
}
