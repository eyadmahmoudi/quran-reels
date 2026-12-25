/**
 * The Hijri date in Algeria: the ministry's calendar when we have it, a formula
 * for every other day.
 */

import { algeriaTime } from './algeria-time'

/**
 * The first day of each month in the calendar of the Algerian Ministry of Religious
 * Affairs, in order and without gaps.
 *
 * TO DO BY HAND:
 * - When the ministry publishes 1449, add its months here and change LAST_DAY.
 * - The moon sighting can move رمضان (9), شوال (10) and ذو الحجة (12): correct their day here.
 */
const OFFICIAL_MONTHS: Array<[year: number, month: number, firstDay: string]> = [
  [1448, 1, '2026-06-16'],
  [1448, 2, '2026-07-16'],
  [1448, 3, '2026-08-14'],
  [1448, 4, '2026-09-13'],
  [1448, 5, '2026-10-12'],
  [1448, 6, '2026-11-11'],
  [1448, 7, '2026-12-11'],
  [1448, 8, '2027-01-09'],
  [1448, 9, '2027-02-08'],
  [1448, 10, '2027-03-10'],
  [1448, 11, '2027-04-08'],
  [1448, 12, '2027-05-08'],
]
/** The last day of the last month above. */
const LAST_DAY = '2027-06-05'

const HIJRI_MONTHS = [
  'محرم', 'صفر', 'ربيع الأول', 'ربيع الثاني',
  'جمادى الأولى', 'جمادى الآخرة', 'رجب', 'شعبان',
  'رمضان', 'شوال', 'ذو القعدة', 'ذو الحجة',
]

const HIJRI_MONTHS_EN = [
  'Muharram', 'Safar', 'Rabi al-Awwal', 'Rabi al-Thani',
  'Jumada al-Ula', 'Jumada al-Thani', 'Rajab', 'Sha\'ban',
  'Ramadan', 'Shawwal', 'Dhu al-Qi\'dah', 'Dhu al-Hijjah',
]

function toArabicNumerals(n: number): string {
  return n.toString().replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[+d])
}

interface HijriDay {
  year: number
  month: number
  day: number
}

const dayNumber = (isoDate: string) => Date.parse(isoDate) / 86_400_000

/** Undefined outside the months of the ministry. */
function officialHijri(year: number, month: number, day: number): HijriDay | undefined {
  const today = Date.UTC(year, month - 1, day) / 86_400_000
  if (today > dayNumber(LAST_DAY)) return undefined
  const current = OFFICIAL_MONTHS.findLast(([, , firstDay]) => dayNumber(firstDay) <= today)
  return current && { year: current[0], month: current[1], day: today - dayNumber(current[2]) + 1 }
}

/** Tabular Islamic calendar (Kuwaiti algorithm). It can be a day away from the ministry. */
function tabularHijri(year: number, month: number, day: number): HijriDay {
  // Convert Gregorian to Julian Day Number
  if (month <= 2) {
    year -= 1
    month += 12
  }
  const A = Math.floor(year / 100)
  const B = 2 - A + Math.floor(A / 4)
  const JD = Math.floor(365.25 * (year + 4716)) + Math.floor(30.6001 * (month + 1)) + day + B - 1524.5

  // Convert Julian Day to Hijri
  const L = Math.floor(JD - 1948439.5 + 10632)
  const N = Math.floor((L - 1) / 10631)
  let adjustedL = L - 10631 * N + 354
  const J = Math.floor((10985 - adjustedL) / 5316) * Math.floor((50 * adjustedL) / 17719) + Math.floor(adjustedL / 5670) * Math.floor((43 * adjustedL) / 15238)
  adjustedL = adjustedL - Math.floor((30 - J) / 15) * Math.floor((17719 * J) / 50) - Math.floor(J / 16) * Math.floor((15238 * J) / 43) + 29
  const hijriMonth = Math.floor((24 * adjustedL) / 709)
  const hijriDay = adjustedL - Math.floor((709 * hijriMonth) / 24)
  const hijriYear = 30 * N + J - 30

  return { year: hijriYear, month: hijriMonth, day: hijriDay }
}

/** The date changes at midnight in Algeria, wherever the visitor is. */
export function getHijriDate(date: Date = new Date()): HijriDay & {
  monthNameAr: string
  monthNameEn: string
  formattedAr: string
  formattedEn: string
} {
  const { year, month, day } = algeriaTime(date)
  const h = officialHijri(year, month, day) ?? tabularHijri(year, month, day)

  return {
    ...h,
    monthNameAr: HIJRI_MONTHS[h.month - 1] || '',
    monthNameEn: HIJRI_MONTHS_EN[h.month - 1] || '',
    formattedAr: `${toArabicNumerals(h.day)} ${HIJRI_MONTHS[h.month - 1]} ${toArabicNumerals(h.year)}`,
    formattedEn: `${h.day} ${HIJRI_MONTHS_EN[h.month - 1]} ${h.year} AH`,
  }
}
