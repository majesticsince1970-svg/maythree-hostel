import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface ModuleTab {
  value: string
  label: string
  icon?: LucideIcon
  badge?: number
}

interface ModuleTabsProps {
  tabs: ModuleTab[]
  value: string
  onChange: (value: string) => void
  label: string
  className?: string
}

/**
 * Section switcher used at the top of each module.
 * On phones it scrolls sideways in a single row; on wider screens a long list wraps onto a second row.
 */
export function ModuleTabs({ tabs, value, onChange, label, className }: ModuleTabsProps) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn(
        "no-print -mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 scrollbar-none sm:mx-0 sm:w-fit sm:max-w-full sm:flex-wrap sm:rounded-xl sm:border sm:bg-card sm:p-1.5 sm:shadow-sm",
        className
      )}
    >
      {tabs.map((tab) => {
        const Icon = tab.icon
        const active = tab.value === value
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.value)}
            className={cn(
              "inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 sm:rounded-lg sm:border-transparent",
              active
                ? "border-primary bg-primary text-primary-foreground shadow-sm"
                : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground sm:bg-transparent"
            )}
          >
            {Icon && <Icon className="h-4 w-4 shrink-0" />}
            {tab.label}
            {tab.badge !== undefined && tab.badge > 0 && (
              <span
                className={cn(
                  "flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-bold",
                  active ? "bg-primary-foreground text-primary" : "bg-destructive text-destructive-foreground"
                )}
              >
                {tab.badge}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

interface PageHeaderProps {
  title: string
  description?: string
  icon?: LucideIcon
  actions?: React.ReactNode
}

/** Consistent page title block: title + one-line description, actions wrap below on phones. */
export function PageHeader({ title, description, icon: Icon, actions }: PageHeaderProps) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight sm:text-2xl">
          {Icon && <Icon className="h-5 w-5 shrink-0 text-primary sm:h-6 sm:w-6" />}
          <span className="truncate">{title}</span>
        </h1>
        {description && <p className="mt-0.5 hidden text-sm text-muted-foreground sm:block">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 no-print">{actions}</div>}
    </div>
  )
}
