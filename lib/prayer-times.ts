import { algeriaTime } from './algeria-time'

// Prayer times the way the Algerian ministry's official calendar gives them:
// Fajr 18°, Isha 17°, Asr when the shadow equals the object, every time rounded up
// to the next minute, and Maghrib 3 minutes after sunset. Algeria is UTC+1 all year.
const rad = Math.PI / 180
const sin = (d: number) => Math.sin(d * rad)
const cos = (d: number) => Math.cos(d * rad)

/** Declination of the sun (degrees) and equation of time (hours) at a moment. */
function sun(daysSince2000: number) {
  const g = 357.529 + 0.98560028 * daysSince2000
  const q = 280.459 + 0.98564736 * daysSince2000
  const longitude = q + 1.915 * sin(g) + 0.02 * sin(2 * g)
  const tilt = 23.439 - 0.00000036 * daysSince2000
  const rightAscension = Math.atan2(cos(tilt) * sin(longitude), cos(longitude)) / rad / 15
  const hours = q / 15 - rightAscension
  return {
    declination: Math.asin(sin(tilt) * sin(longitude)) / rad,
    equation: ((((hours + 12) % 24) + 24) % 24) - 12,
  }
}

/** Minutes after midnight, Algerian time. */
export function prayerMinutes(year: number, month: number, day: number, latitude: number, longitude: number) {
  const days = Date.UTC(year, month - 1, day) / 86_400_000 - 10_957.5
  const at = (hour: number) => sun(days + (hour - 1) / 24)
  const noonFor = (hour: number) => 13 - at(hour).equation - longitude / 15

  /** The moment the sun is at `altitude`, before (-1) or after (+1) noon. */
  const solve = (guess: number, side: 1 | -1, altitude: (declination: number) => number) => {
    let hour = guess
    for (let i = 0; i < 5; i++) {
      const { declination } = at(hour)
      const angle = Math.acos(
        (sin(altitude(declination)) - sin(latitude) * sin(declination)) / (cos(latitude) * cos(declination)),
      )
      hour = noonFor(hour) + (side * angle) / rad / 15
    }
    return hour
  }
  const asrAltitude = (declination: number) =>
    Math.atan(1 / (1 + Math.tan(Math.abs(latitude - declination) * rad))) / rad
  const up = (hour: number, extra = 0) => Math.ceil(hour * 60 - 1e-6) + extra

  return {
    Fajr: up(solve(5, -1, () => -18)),
    Sunrise: up(solve(7, -1, () => -0.833)),
    Dhuhr: up(noonFor(noonFor(12.8))),
    Asr: up(solve(15.5, 1, asrAltitude)),
    Maghrib: up(solve(18.5, 1, () => -0.833), 3),
    Isha: up(solve(20, 1, () => -17)),
  }
}

export type PrayerMinutes = ReturnType<typeof prayerMinutes>
export type PrayerName = keyof PrayerMinutes

/** The times of the day it is now in Algeria. */
export function prayersOfDay(now: Date, latitude: number, longitude: number): PrayerMinutes {
  const { year, month, day } = algeriaTime(now)
  return prayerMinutes(year, month, day, latitude, longitude)
}

export interface NextPrayer {
  name: PrayerName
  /** Minutes after midnight, on the day of that prayer. */
  time: number
  minutesLeft: number
  isTomorrow: boolean
}

export function getNextPrayer(now: Date, latitude: number, longitude: number): NextPrayer {
  const { year, month, day, minutes } = algeriaTime(now)
  const today = prayerMinutes(year, month, day, latitude, longitude)
  // Sunrise is not a prayer.
  for (const name of ['Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'] as const) {
    if (today[name] > minutes) {
      return { name, time: today[name], minutesLeft: today[name] - minutes, isTomorrow: false }
    }
  }
  // Day 32 is the first day of the next month: Date.UTC counts on.
  const time = prayerMinutes(year, month, day + 1, latitude, longitude).Fajr
  return { name: 'Fajr', time, minutesLeft: 24 * 60 - minutes + time, isTomorrow: true }
}

/** 385 → 06:25 */
export const formatTime = (minutes: number): string =>
  [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, '0')).join(':')
