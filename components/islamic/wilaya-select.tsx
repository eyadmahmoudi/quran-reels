'use client'

import { MapPin } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { WILAYAS } from '@/lib/wilayas'

export function WilayaSelect({ value, onChange }: { value: number; onChange: (wilaya: number) => void }) {
  return (
    <Select dir="rtl" value={String(value)} onValueChange={(v) => onChange(Number(v))}>
      <SelectTrigger
        size="sm"
        aria-label="الولاية"
        className="w-auto gap-1 rounded-[6px] px-2 py-0 text-[11px] text-ink-tertiary data-[size=sm]:h-7 [&_svg:not([class*='size-'])]:size-3"
      >
        <MapPin />
        <SelectValue>{WILAYAS.find(([number]) => number === value)?.[1]}</SelectValue>
      </SelectTrigger>
      <SelectContent className="max-h-[min(320px,var(--radix-select-content-available-height))]">
        {WILAYAS.map(([number, name]) => (
          // textValue: typing the first letters of a name finds it.
          <SelectItem key={number} value={String(number)} textValue={name} className="text-[13px]">
            <span className="inline-block w-6 text-[11px] text-ink-tertiary tabular-nums">{number}</span>
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
