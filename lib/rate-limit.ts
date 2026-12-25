/**
 * Limits how often one visitor can do something.
 *
 * The counts are in the memory of one server instance. A new instance starts
 * from zero, so this stops simple abuse only. See the README for a stronger rule.
 */
export function createRateLimiter(max: number, windowMs: number) {
  const visits = new Map<string, number[]>()

  /** Counts one visit. Returns 0 when allowed, or the time to wait in ms. */
  return (visitor: string, now = Date.now()): number => {
    // Forget old visitors, so the memory cannot grow without limit.
    if (visits.size > 5000) {
      for (const [key, times] of visits) if (times[times.length - 1] <= now - windowMs) visits.delete(key)
    }
    const recent = (visits.get(visitor) ?? []).filter((time) => time > now - windowMs)
    if (recent.length >= max) return recent[0] + windowMs - now
    visits.set(visitor, [...recent, now])
    return 0
  }
}

/** The address of the visitor. Vercel sets these headers itself. */
export function getVisitorIp(headers: Headers): string {
  return headers.get('x-real-ip')?.trim()
    || headers.get('x-forwarded-for')?.split(',')[0].trim()
    || 'unknown'
}
