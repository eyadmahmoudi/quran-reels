export interface AlgeriaTime {
  year: number
  /** 1 to 12 */
  month: number
  day: number
  /** Minutes after midnight */
  minutes: number
}

/** The date and time on a clock in Algeria (Africa/Algiers), wherever the visitor is. */
export function algeriaTime(date: Date): AlgeriaTime {
  // UTC+1 all year: no summer time.
  const clock = new Date(date.getTime() + 3_600_000)
  return {
    year: clock.getUTCFullYear(),
    month: clock.getUTCMonth() + 1,
    day: clock.getUTCDate(),
    minutes: clock.getUTCHours() * 60 + clock.getUTCMinutes(),
  }
}
