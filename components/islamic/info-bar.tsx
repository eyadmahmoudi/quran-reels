'use client'

import { useState, useEffect } from 'react'
import { Clock, Info, MapPin } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { getHijriDate } from '@/lib/hijri-date'
import { formatTime, getNextPrayer, prayersOfDay, type PrayerName } from '@/lib/prayer-times'
import { DEFAULT_WILAYA, WILAYAS } from '@/lib/wilayas'
import { WilayaSelect } from './wilaya-select'

const PRAYER_NAMES_AR: Record<PrayerName, string> = {
  Fajr: 'الفجر',
  Sunrise: 'الشروق',
  Dhuhr: 'الظهر',
  Asr: 'العصر',
  Maghrib: 'المغرب',
  Isha: 'العشاء',
}

const PRAYER_ORDER: PrayerName[] = ['Fajr', 'Sunrise', 'Dhuhr', 'Asr', 'Maghrib', 'Isha']

const WILAYA_KEY = 'wilaya'

function formatCountdown(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h > 0) {
    return `${h} س ${m} د`
  }
  return `${m} دقيقة`
}

/** The time, new at the start of every minute. Null in the first HTML, which is older than the visit. */
function useNow(): Date | null {
  const [now, setNow] = useState<Date | null>(null)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const update = () => {
      clearTimeout(timer)
      setNow(new Date())
      timer = setTimeout(update, 60_000 - (Date.now() % 60_000))
    }
    update()
    // The timer stops while the phone sleeps.
    document.addEventListener('visibilitychange', update)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])

  return now
}

/** The chosen wilaya, kept for the next visit. */
function useWilaya() {
  const [wilaya, setWilaya] = useState(DEFAULT_WILAYA)

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(WILAYA_KEY))
      if (WILAYAS.some(([number]) => number === saved)) setWilaya(saved)
    } catch { /* storage is blocked: keep the default */ }
  }, [])

  const choose = (number: number) => {
    setWilaya(number)
    try {
      localStorage.setItem(WILAYA_KEY, String(number))
    } catch { /* storage is blocked: the choice lasts until the page closes */ }
  }

  return [wilaya, choose] as const
}

function MethodNote() {
  const [open, setOpen] = useState(false)
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        type="button"
        aria-label="طريقة حساب المواقيت"
        // A tooltip opens on hover and focus only. This opens it on tap too.
        onClick={(e) => {
          e.preventDefault()
          setOpen(true)
        }}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-ink-tertiary transition-colors hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
      >
        <Info className="h-3.5 w-3.5" />
      </TooltipTrigger>
      <TooltipContent dir="rtl" collisionPadding={12} className="max-w-[260px] leading-relaxed">
        مواقيت محسوبة وفق طريقة وزارة الشؤون الدينية والأوقاف، والمرجع أذان مسجدك
      </TooltipContent>
    </Tooltip>
  )
}

export function IslamicInfoBar() {
  const now = useNow()
  const [wilaya, setWilaya] = useWilaya()

  if (!now) return null

  const [, , latitude, longitude] = WILAYAS.find(([number]) => number === wilaya)!
  const hijriDate = getHijriDate(now)
  const times = prayersOfDay(now, latitude, longitude)
  const nextPrayer = getNextPrayer(now, latitude, longitude)

  return (
    <section aria-label="التاريخ ومواقيت الصلاة" className="w-full border-b border-border-subtle bg-surface">
      <div className="mx-auto flex max-w-screen-xl flex-wrap items-center gap-2 px-4 py-2.5 sm:flex-nowrap sm:gap-4 sm:px-6 sm:py-2">
        {/* ── Hijri Date ────────────────────────────── */}
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] bg-accent-soft text-accent-primary">
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2z" />
              <path d="M12 6v6l4 2" />
            </svg>
          </span>
          <div className="flex flex-col leading-tight sm:flex-row sm:items-center sm:gap-2">
            <span
              className="font-arabic-ui text-[13px] font-medium text-ink-primary"
              dir="rtl"
            >
              {hijriDate.formattedAr}
            </span>
            <span className="hidden text-[11px] text-ink-tertiary sm:inline">|</span>
            <span dir="ltr" className="text-[11px] text-ink-tertiary">
              {hijriDate.formattedEn}
            </span>
          </div>
        </div>

        {/* ── Separator ────────────────────────────── */}
        <div className="hidden h-4 w-px bg-border-subtle sm:block" />

        {/* ── Next Prayer ───────────────────────────── */}
        <div className="order-1 flex w-full items-center gap-2 sm:order-none sm:w-auto">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] bg-gold/15 text-gold">
            <Clock className="h-3.5 w-3.5" />
          </span>
          <div className="flex flex-col leading-tight sm:flex-row sm:items-center sm:gap-2">
            <span className="font-arabic-ui text-[13px] font-medium text-ink-primary" dir="rtl">
              الصلاة القادمة: {PRAYER_NAMES_AR[nextPrayer.name]}
            </span>
            <span className="text-[11px] text-ink-tertiary">
              {formatTime(nextPrayer.time)} — {formatCountdown(nextPrayer.minutesLeft)}
            </span>
          </div>
        </div>

        {/* ── Separator ────────────────────────────── */}
        <div className="hidden h-4 w-px bg-border-subtle sm:block" />

        {/* ── All Prayer Times (compact) ────────────── */}
        {/* Focusable, so the keyboard can scroll it on narrow screens. */}
        <div
          role="group"
          aria-label="مواقيت اليوم"
          tabIndex={0}
          className="order-2 flex w-full items-center gap-1.5 overflow-x-auto rounded-[6px] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[color:var(--accent-ring)] sm:order-none sm:w-auto"
        >
          <MapPin className="h-3 w-3 shrink-0 text-ink-tertiary" />
          {PRAYER_ORDER.map((name) => {
            // These are the times of today. After Isha the next prayer is tomorrow's.
            const isNext = nextPrayer.name === name && !nextPrayer.isTomorrow
            return (
              <div
                key={name}
                className={`flex shrink-0 items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[11px] ${
                  isNext
                    ? 'bg-accent-soft font-medium text-accent-primary'
                    : 'text-ink-tertiary'
                }`}
              >
                <span className="font-arabic-ui" dir="rtl">{PRAYER_NAMES_AR[name]}</span>
                <span className="tabular-nums">{formatTime(times[name])}</span>
              </div>
            )
          })}
        </div>

        {/* ── Wilaya ────────────────────────────────── */}
        <div className="ms-auto flex shrink-0 items-center sm:ms-0">
          <WilayaSelect value={wilaya} onChange={setWilaya} />
          <MethodNote />
        </div>
      </div>
    </section>
  )
}
