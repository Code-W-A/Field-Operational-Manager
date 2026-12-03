"use client"

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { minutesToHM } from "@/lib/hr/time-calc"
import type { TimesheetDayContribution } from "@/lib/hr/timesheet-summary"

function formatDay(date: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return date
  return `${match[3]}.${match[2]}.${match[1]}`
}

export function SummaryDayBreakdown({
  value,
  lines,
  emptyLabel = "Nicio zi în această sumă.",
  footer,
}: {
  value: React.ReactNode
  lines: TimesheetDayContribution[]
  emptyLabel?: string
  footer?: string
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="underline decoration-dotted underline-offset-2 hover:text-blue-700"
          title="Vezi zilele din sumă"
        >
          {value}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3">
        {lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">{emptyLabel}</p>
        ) : (
          <ul className="max-h-64 space-y-1 overflow-auto text-sm">
            {lines.map((line, index) => (
              <li key={`${line.date}-${line.source}-${index}`} className="flex items-start justify-between gap-3">
                <span>
                  {formatDay(line.date)}
                  <span className="text-muted-foreground"> · {line.source}</span>
                </span>
                <span className="font-medium tabular-nums">{minutesToHM(Math.round(line.hours * 60))}</span>
              </li>
            ))}
          </ul>
        )}
        {footer ? <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">{footer}</p> : null}
      </PopoverContent>
    </Popover>
  )
}
