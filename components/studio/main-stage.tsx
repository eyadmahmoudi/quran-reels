'use client'

import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, X } from 'lucide-react'
import { useReel } from '@/lib/reel-context'
import { buildReelStyle } from '@/lib/export-options'
import { useExportSize } from '@/hooks/use-export-size'
import { useGenerator } from './generator-context'
import { PreviewCanvas } from './preview-canvas'
import { EmptyState } from './empty-state'
import { LoadingOverlay } from './loading-overlay'
import { IslamicPatternBg } from './islamic-pattern-bg'

export function MainStage() {
  const { config, verses, versesStatus, tafsirStatus } = useReel()
  const { isGenerating, progress, error } = useGenerator()
  const message = error
    ?? (versesStatus === 'failed' ? 'تعذّر تحميل الآيات. تحقق من الاتصال ثم أعد اختيار السورة.' : null)
    ?? (tafsirStatus === 'failed' ? 'تعذّر تحميل التفسير، سيظهر الفيديو بدونه.' : null)
  const [closedMessage, setClosedMessage] = useState<string | null>(null)
  // The next problem shows again, even with the same words.
  useEffect(() => { if (!message) setClosedMessage(null) }, [message])
  const style = useMemo(() => buildReelStyle(config), [config])
  const size = useExportSize()

  const hasSurah = !!config.surah
  const firstVerse = verses[0]
  const showPreview = hasSurah && !!firstVerse

  return (
    <main className="relative flex flex-1 flex-col items-center justify-center overflow-hidden bg-canvas px-4 py-6 sm:px-6 sm:py-8">
      <IslamicPatternBg />

      {/* Warm ambient glow */}
      <div
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_60%_40%_at_50%_50%,rgba(31,78,61,0.05),transparent)]"
        aria-hidden
      />
      <div
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_40%_30%_at_50%_100%,rgba(184,137,58,0.04),transparent)]"
        aria-hidden
      />

      {/* Canvas frame — 9:16 aspect. Constrained so controls remain reachable. */}
      <div className="relative z-10 mx-auto flex w-full max-w-[280px] items-center justify-center sm:max-w-[320px] lg:h-full lg:max-w-[min(100%,calc(100vh*0.5625))]">
        <div className="relative aspect-[9/16] w-full lg:h-full lg:max-h-[min(720px,calc(100vh-200px))] lg:w-auto">
          <div
            className="relative h-full w-full overflow-hidden rounded-[18px] bg-black shadow-canvas"
            style={{
              boxShadow:
                '0 32px 64px -16px rgba(26,23,20,0.18), 0 16px 32px -8px rgba(26,23,20,0.12), inset 0 0 0 1px rgba(255,255,255,0.6)',
            }}
          >
            {showPreview ? (
              <PreviewCanvas style={style} verse={firstVerse} />
            ) : (
              <EmptyState />
            )}

            {isGenerating && <LoadingOverlay progress={progress} />}

            {/* On the frame: under it there is no room on most screens. */}
            {message && message !== closedMessage && (
              <div
                role="alert"
                dir="rtl"
                className="absolute inset-x-3 bottom-3 z-30 flex items-start gap-2 rounded-[8px] border border-destructive/30 bg-surface px-3 py-2 text-[12px] leading-relaxed text-destructive shadow-md"
              >
                <AlertCircle className="mt-1 h-3.5 w-3.5 shrink-0" />
                <span className="flex-1">{message}</span>
                <button
                  type="button"
                  onClick={() => setClosedMessage(message)}
                  aria-label="إغلاق الرسالة"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive/40"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Meta line under canvas */}
          <div className="mt-3 flex items-center justify-between text-[11px] text-ink-tertiary">
            <span dir="ltr" className="font-mono tabular-nums">{size.width} × {size.height} · 9:16</span>
            {hasSurah ? (
              <span className="tabular-nums">
                <span className="text-ink-secondary">
                  {config.surah?.name_simple}
                </span>
                <span className="mx-1.5 text-border-default">·</span>
                {config.startVerse}–{config.endVerse}
              </span>
            ) : (
              <span className="text-ink-tertiary" dir="rtl">لم يتم اختيار سورة</span>
            )}
          </div>

        </div>
      </div>
    </main>
  )
}
