import * as React from "react"
import { cn } from "@/lib/utils"

interface TabsContextValue {
  value: string
  onValueChange: (value: string) => void
}

// Context (rather than cloning props into direct children) so the tab strip keeps working
// when it is wrapped in layout elements such as a row that also holds a search box.
const TabsContext = React.createContext<TabsContextValue | null>(null)

function useTabs(): TabsContextValue {
  const context = React.useContext(TabsContext)
  if (!context) throw new Error('Tabs components must be used inside <Tabs>')
  return context
}

interface TabsProps {
  value: string
  onValueChange: (value: string) => void
  children: React.ReactNode
  className?: string
}

export function Tabs({ value, onValueChange, children, className }: TabsProps) {
  const context = React.useMemo(() => ({ value, onValueChange }), [value, onValueChange])
  return (
    <TabsContext.Provider value={context}>
      <div className={className} data-value={value}>{children}</div>
    </TabsContext.Provider>
  )
}

interface TabsListProps {
  children: React.ReactNode
  className?: string
}

/** Tab strip. Scrolls sideways on narrow screens instead of wrapping or overflowing the page. */
export function TabsList({ children, className }: TabsListProps) {
  return (
    <div className="max-w-full overflow-x-auto scrollbar-none no-print">
      <div
        role="tablist"
        className={cn("inline-flex min-h-[44px] items-center gap-1 rounded-lg bg-muted p-1 text-muted-foreground", className)}
      >
        {children}
      </div>
    </div>
  )
}

interface TabsTriggerProps {
  value: string
  children: React.ReactNode
  className?: string
}

export function TabsTrigger({ value, children, className }: TabsTriggerProps) {
  const tabs = useTabs()
  const active = tabs.value === value
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      className={cn(
        "inline-flex min-h-[36px] shrink-0 items-center justify-center whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium ring-offset-background transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        active
          ? "bg-background text-foreground shadow-sm"
          : "hover:bg-background/50 hover:text-foreground",
        className
      )}
      onClick={() => tabs.onValueChange(value)}
    >
      {children}
    </button>
  )
}

interface TabsContentProps {
  value: string
  children: React.ReactNode
  className?: string
}

export function TabsContent({ value, children, className }: TabsContentProps) {
  const tabs = useTabs()
  if (tabs.value !== value) return null
  return <div role="tabpanel" className={cn("mt-3", className)}>{children}</div>
}
