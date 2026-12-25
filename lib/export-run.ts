/**
 * The life of one export. Each export owns its own run, so cancelling one can
 * never bring it back to life when the next one starts.
 */

export class ExportCancelled extends Error {
  constructor() {
    super('Export cancelled')
    this.name = 'ExportCancelled'
  }
}

export class ExportRun {
  private readonly controller = new AbortController()
  private cleanups: Array<() => void> = []
  private disposed = false

  get signal(): AbortSignal {
    return this.controller.signal
  }

  get cancelled(): boolean {
    return this.controller.signal.aborted
  }

  /** Registers something to release when the run ends or is cancelled. */
  onDispose(cleanup: () => void) {
    if (this.disposed) cleanup()
    else this.cleanups.push(cleanup)
  }

  throwIfCancelled() {
    if (this.cancelled) throw new ExportCancelled()
  }

  /** Waits for `promise`, but stops waiting as soon as the run is cancelled. */
  async wait<T>(promise: Promise<T>): Promise<T> {
    if (this.cancelled) {
      promise.catch(() => {}) // nobody will read its error
      throw new ExportCancelled()
    }
    let stopWaiting = () => {}
    const cancelled = new Promise<never>((_, reject) => {
      stopWaiting = () => reject(new ExportCancelled())
      this.signal.addEventListener('abort', stopWaiting, { once: true })
    })
    try {
      return await Promise.race([promise, cancelled])
    } finally {
      this.signal.removeEventListener('abort', stopWaiting)
    }
  }

  cancel() {
    this.controller.abort()
    this.dispose()
  }

  /** Releases everything, newest first. Safe to call more than once. */
  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const cleanup of this.cleanups.reverse()) {
      try {
        cleanup()
      } catch (err) {
        console.warn('[export] cleanup failed:', err)
      }
    }
    this.cleanups = []
  }
}
