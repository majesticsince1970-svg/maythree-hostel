import { Card, CardContent } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import type { LucideIcon } from 'lucide-react'

type StatTone = 'primary' | 'green' | 'yellow' | 'amber' | 'blue' | 'red' | 'orange'

interface StatCardProps {
  title: string
  value: string | number
  subtitle?: string
  icon: LucideIcon
  trend?: 'up' | 'down' | 'neutral'
  className?: string
  /** Legacy colour hint such as "text-green-600"; mapped onto a fixed tone so Tailwind can see the classes. */
  iconColor?: string
  /** When set the whole card becomes a button. */
  onClick?: () => void
}

const TONES: Record<StatTone, string> = {
  primary: 'bg-primary/10 text-primary',
  green: 'bg-green-100 text-green-700',
  yellow: 'bg-yellow-100 text-yellow-700',
  amber: 'bg-amber-100 text-amber-700',
  blue: 'bg-blue-100 text-blue-700',
  red: 'bg-red-100 text-red-700',
  orange: 'bg-orange-100 text-orange-700',
}

function toneFor(iconColor: string | undefined): StatTone {
  if (!iconColor) return 'primary'
  const match = (Object.keys(TONES) as StatTone[]).find(tone => iconColor.includes(tone))
  return match || 'primary'
}

export function StatCard({ title, value, subtitle, icon: Icon, trend, className, iconColor, onClick }: StatCardProps) {
  const body = (
    <CardContent className="p-3 sm:p-5">
      <div className="flex items-start justify-between gap-1">
        <p className="min-w-0 break-words text-xs font-medium leading-snug text-muted-foreground sm:text-sm">{title}</p>
        <div className={cn("hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg min-[400px]:flex sm:h-10 sm:w-10", TONES[toneFor(iconColor)])}>
          <Icon className="h-4 w-4 sm:h-5 sm:w-5" />
        </div>
      </div>
      <p className="mt-1 truncate text-xl font-bold tracking-tight sm:text-2xl">{value}</p>
      {subtitle && (
        <p className={cn(
          "mt-0.5 text-xs",
          trend === 'up' ? 'text-green-700' : trend === 'down' ? 'text-red-600' : 'text-muted-foreground'
        )}>
          {subtitle}
        </p>
      )}
    </CardContent>
  )

  if (onClick) {
    return (
      <Card className={cn("transition-shadow hover:shadow-md", className)}>
        <button
          type="button"
          onClick={onClick}
          className="block w-full rounded-[inherit] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          {body}
        </button>
      </Card>
    )
  }

  return <Card className={className}>{body}</Card>
}
