import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PERIOD_PRESET_LABEL, resolvePeriod, type PeriodDates, type PeriodPreset, type PeriodState } from '@/lib/ledger'
import { cn } from '@/lib/utils'

const PRESETS: PeriodPreset[] = ['this_fy', 'this_month', 'last_month', 'last_fy', 'all', 'custom']

const selectClass =
  'mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

interface PeriodPickerProps {
  id: string
  value: PeriodState
  onChange: (next: PeriodState) => void
  dates: PeriodDates
  className?: string
}

/** Period chooser shared by the ledger screens: a quick choice plus exact from and to dates. */
export function PeriodPicker({ id, value, onChange, dates, className }: PeriodPickerProps) {
  const range = resolvePeriod(value, dates)
  const invalid = !!range.from && !!range.to && range.from > range.to
  return (
    <div className={cn('grid gap-3 sm:grid-cols-[minmax(0,14rem)_repeat(2,minmax(0,10rem))]', className)}>
      <div>
        <Label htmlFor={`${id}-preset`}>Period</Label>
        <select
          id={`${id}-preset`}
          className={selectClass}
          value={value.preset}
          onChange={(e) => {
            const preset = e.target.value as PeriodPreset
            onChange(preset === 'custom' ? { preset, from: range.from, to: range.to } : { ...value, preset })
          }}
        >
          {PRESETS.map(p => <option key={p} value={p}>{PERIOD_PRESET_LABEL[p]}</option>)}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:contents">
        <div>
          <Label htmlFor={`${id}-from`}>From</Label>
          <Input
            id={`${id}-from`} type="date" className="mt-1 h-11" value={range.from} max={dates.today} aria-invalid={invalid}
            onChange={(e) => { if (e.target.value) onChange({ preset: 'custom', from: e.target.value, to: range.to }) }}
          />
        </div>
        <div>
          <Label htmlFor={`${id}-to`}>To</Label>
          <Input
            id={`${id}-to`} type="date" className="mt-1 h-11" value={range.to} max={dates.today} aria-invalid={invalid}
            onChange={(e) => { if (e.target.value) onChange({ preset: 'custom', from: range.from, to: e.target.value }) }}
          />
        </div>
      </div>
      {invalid && <p className="text-xs text-destructive sm:col-span-3" role="alert">The "from" date is after the "to" date.</p>}
    </div>
  )
}
