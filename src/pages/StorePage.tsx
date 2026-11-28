import { useSearchParams } from 'react-router-dom'
import { StorePOSPage } from '@/pages/StorePOSPage'
import { StoreProductsPage } from '@/pages/StoreProductsPage'
import { StorePurchasesPage } from '@/pages/StorePurchasesPage'
import { StoreStockPage } from '@/pages/StoreStockPage'
import { ModuleTabs, PageHeader, type ModuleTab } from '@/components/ModuleTabs'
import { Store, ShoppingCart, Package, TruckIcon, ClipboardCheck } from 'lucide-react'

const tabs: ModuleTab[] = [
  { value: 'pos', label: 'Point of Sale', icon: ShoppingCart },
  { value: 'products', label: 'Products', icon: Package },
  { value: 'purchases', label: 'Purchases', icon: TruckIcon },
  { value: 'stock', label: 'Stock & Audit', icon: ClipboardCheck },
]

export function StorePage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedTab = searchParams.get('tab') || 'pos'
  const currentTab = tabs.some(t => t.value === requestedTab) ? requestedTab : 'pos'

  return (
    <div className="space-y-5">
      <PageHeader
        title="Hostel Store"
        description="Billing, product catalogue, supplier purchases and stock counts"
        icon={Store}
      />

      <ModuleTabs
        label="Store sections"
        tabs={tabs}
        value={currentTab}
        onChange={(tab) => setSearchParams({ tab })}
      />

      {currentTab === 'pos' && <StorePOSPage />}
      {currentTab === 'products' && <StoreProductsPage />}
      {currentTab === 'purchases' && <StorePurchasesPage />}
      {currentTab === 'stock' && <StoreStockPage />}
    </div>
  )
}
