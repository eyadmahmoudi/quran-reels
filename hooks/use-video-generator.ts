'use client'

import { useState, useCallback, useEffect, useRef } from 'react'
import type { Verse } from '@/lib/quran-types'
import { buildDisplaySegments, FADE_DURATION_MS, type Clip, type DisplaySegment } from '@/lib/display-segments'
import { fetchAudioSegments, fetchQDCVerseAudioUrls, fetchLocalSegments } from '@/lib/quran-api'
import {
  drawContent, drawFrame, drawVerseStill, loadBackgroundImage, loadReelFonts,
  type ReelContent,
} from '@/lib/reel-renderer'
import type { ReelExportOptions } from '@/lib/export-options'
import { getExportSize, pickRecordingType } from '@/lib/export-format'
import { ExportRun } from '@/lib/export-run'

interface UseVideoGeneratorReturn {
  isGenerating: boolean
  progress: number
  error: string | null
  generateVideo: (options: ReelExportOptions) => Promise<void>
  cancelGeneration: () => void
}

// ═══════════════════════════════════════════════════════════════════════
// AUDIO ANALYSIS
// ═══════════════════════════════════════════════════════════════════════

function findLeadingSilenceMs(buffer: AudioBuffer, threshold = 0.01): number {
  const sr = buffer.sampleRate
  const maxSearch = Math.min(buffer.length, Math.floor(sr * 0.8))
  const ch0 = buffer.getChannelData(0)
  for (let i = 0; i < maxSearch; i++) {
    if (Math.abs(ch0[i]) > threshold) {
      const startSample = Math.max(0, i - Math.floor(sr * 0.01))
      return (startSample / sr) * 1000
    }
  }
  return 0
}

function findTrailingSilenceMs(buffer: AudioBuffer, threshold = 0.01): number {
  const sr = buffer.sampleRate
  const maxSearch = Math.min(buffer.length, Math.floor(sr * 0.8))
  const ch0 = buffer.getChannelData(0)
  for (let i = buffer.length - 1; i >= buffer.length - maxSearch; i--) {
    if (Math.abs(ch0[i]) > threshold) {
      const endSample = Math.min(buffer.length, i + Math.floor(sr * 0.01))
      return ((buffer.length - endSample) / sr) * 1000
    }
  }
  return 0
}

/**
 * Detects INTERNAL silence pauses within a verse's AudioBuffer.
 *
 * v4 — Tuning notes:
 *
 * 1. minGapMs = 130
 *    Reciters like Nasser Al-Qatami have brief wa9f pauses (~150–250ms)
 *    that the previous v3 threshold (250ms) missed entirely, leaving the
 *    pipeline with zero data and dropping it into proportional fallback.
 *    Lowered to 130ms to catch those. False-positive "breath" pauses
 *    that don't fall near a text-derived chunk boundary are rejected
 *    downstream by the MAX_PAUSE_TO_BOUNDARY_DIST = 0.13 filter, so
 *    catching too many pauses here is safe.
 *
 * 2. RMS threshold = 0.025
 *    Some everyayah MP3s have a residual noise floor in their silences
 *    (compression artifact / mic hiss) that sat above the previous
 *    0.015 threshold, causing pause windows to never trigger. 0.025 is
 *    permissive enough to catch those while still being below typical
 *    speech RMS (~0.05–0.20).
 *
 * 3. Cluster-merge window = 800ms (was 2000ms)
 *    The old 2-second window was over-aggressive — it would collapse two
 *    real wa9f pauses 1.5s apart into one boundary, losing a chunk
 *    transition. 800ms still merges true double-pauses (brief stop +
 *    breath + longer stop) without conflating distinct phrase breaks.
 *
 * 4. Merged pauses return their midpoint, so the visual transition is
 *    centered in the silence.
 */
function findInternalPauses(
  buffer: AudioBuffer,
  threshold = 0.025,       // ← raised from 0.015
  minGapMs = 130           // ← lowered from 250
): Array<{ startMs: number; endMs: number }> {
  const sr = buffer.sampleRate
  const ch0 = buffer.getChannelData(0)
  const windowSamples = Math.floor(sr * 0.02)

  const leadMs = findLeadingSilenceMs(buffer)
  const trailMs = findTrailingSilenceMs(buffer)
  const bufDurationMs = (buffer.length / sr) * 1000

  const searchStartSample = Math.floor(sr * (leadMs + 200) / 1000)
  const searchEndSample = Math.floor(sr * (bufDurationMs - trailMs - 200) / 1000)
  if (searchStartSample >= searchEndSample) return []

  const minGapSamples = Math.floor(sr * (minGapMs / 1000))
  const rawPauses: Array<{ startMs: number; endMs: number }> = []
  let inSilence = false
  let silenceStartSample = 0

  for (let i = searchStartSample; i < searchEndSample; i += windowSamples) {
    let sumSq = 0
    const winEnd = Math.min(i + windowSamples, buffer.length)
    for (let j = i; j < winEnd; j++) { sumSq += ch0[j] * ch0[j] }
    const rms = Math.sqrt(sumSq / (winEnd - i))

    if (rms < threshold) {
      if (!inSilence) { inSilence = true; silenceStartSample = i }
    } else {
      if (inSilence) {
        if (i - silenceStartSample >= minGapSamples) {
          rawPauses.push({
            startMs: (silenceStartSample / sr) * 1000,
            endMs: (i / sr) * 1000,
          })
        }
        inSilence = false
      }
    }
  }
  if (inSilence && (searchEndSample - silenceStartSample) >= minGapSamples) {
    rawPauses.push({
      startMs: (silenceStartSample / sr) * 1000,
      endMs: (searchEndSample / sr) * 1000,
    })
  }

  // ── FILTER BREATHING PAUSES ──
  const filtered: Array<{ startMs: number; endMs: number }> = [...rawPauses]

  for (let i = filtered.length - 1; i > 0; i--) {
    const prev = filtered[i - 1]
    const curr = filtered[i]
    const gap = curr.startMs - prev.endMs

    if (gap < 800) {
      const prevDur = prev.endMs - prev.startMs
      const currDur = curr.endMs - curr.startMs
      if (prevDur <= currDur) {
        filtered.splice(i - 1, 1)
      } else {
        filtered.splice(i, 1)
      }
    }
  }

  return filtered
}


// ═══════════════════════════════════════════════════════════════════════
// EXPORT
// ═══════════════════════════════════════════════════════════════════════

const TAAWUDH_TEXT = 'أَعُوذُ بِاللَّهِ مِنَ الشَّيْطَانِ الرَّجِيمِ'
const BISMILLAH_TEXT = 'بِسۡمِ ٱللَّهِ ٱلرَّحۡمَٰنِ ٱلرَّحِيمِ'

const RECORDING_FAILED = 'Video recording failed. Downloaded verse images instead.'
const RECORDING_UNSUPPORTED = 'Video recording is not supported in this browser. Downloaded verse images instead.'

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  // Some browsers read the file only after the click has been handled.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Image fallback: one PNG per verse, drawn exactly like the preview. */
async function exportVerseImages(
  run: ExportRun,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  options: ReelExportOptions,
  image: HTMLImageElement | null,
  onProgress: (n: number) => void,
) {
  const { verses, style } = options
  for (let i = 0; i < verses.length; i++) {
    drawVerseStill(ctx, canvas.width, style, image, verses[i], i * 3000)
    const blob = await run.wait(new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not create the image'))), 'image/png')
    }))
    downloadBlob(blob, `verse-${verses[i].verse_key.replace(':', '-')}.png`)
    onProgress(50 + ((i + 1) / verses.length) * 40)
    if (i < verses.length - 1) await run.wait(new Promise((r) => setTimeout(r, 100)))
  }
}

function toContent(segment: DisplaySegment, verses: Verse[]): ReelContent | undefined {
  if (segment.type === 'intro') return { type: 'intro', text: segment.introText ?? '' }
  const verse = segment.verseIndex !== undefined ? verses[segment.verseIndex] : undefined
  if (!verse) return undefined
  return {
    type: 'verse',
    verse,
    text: segment.text,
    translation: segment.translation,
    showMarker: segment.showMarker,
  }
}

interface Recording {
  run: ExportRun
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  audioCtx: AudioContext
  audio: AudioBuffer
  durationMs: number
  segments: DisplaySegment[]
  options: ReelExportOptions
  image: HTMLImageElement | null
  mimeType: string
  videoBitsPerSecond: number
  onProgress: (n: number) => void
}

/** Plays the audio in real time, draws the frames and returns the video. */
async function recordVideo(recording: Recording): Promise<Blob> {
  const { run, canvas, ctx, audioCtx, audio, durationMs, segments, options, image, mimeType, onProgress } = recording
  const { verses, style } = options

  const audioDest = audioCtx.createMediaStreamDestination()
  const source = audioCtx.createBufferSource()
  source.buffer = audio
  source.connect(audioDest)

  const stream = new MediaStream([
    ...canvas.captureStream(30).getVideoTracks(),
    ...audioDest.stream.getAudioTracks(),
  ])
  run.onDispose(() => stream.getTracks().forEach((track) => track.stop()))

  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: recording.videoBitsPerSecond,
    audioBitsPerSecond: 320_000,
  })
  const parts: Blob[] = []
  recorder.ondataavailable = (e) => { if (e.data.size > 0) parts.push(e.data) }
  const recorded = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(parts, { type: mimeType }))
    recorder.onerror = (e) => reject(new Error('MediaRecorder: ' + (e as ErrorEvent).message))
  })
  run.onDispose(() => { if (recorder.state !== 'inactive') recorder.stop() })

  const draw = (segment: DisplaySegment, opacity: number, elapsedMs: number) =>
    drawFrame(ctx, canvas.width, style, image, toContent(segment, verses), {
      animTimeMs: elapsedMs,
      progress: Math.min(elapsedMs / durationMs, 1),
      opacity,
    })

  // Draw a cold first frame before recording starts
  if (segments[0]) draw(segments[0], 1, 0)

  recorder.start()
  const audioStartTime = audioCtx.currentTime
  source.start(audioStartTime)
  run.onDispose(() => source.stop())

  // A worker keeps ticking when the tab is in the background; page timers do not.
  const timerUrl = URL.createObjectURL(new Blob(
    ['setInterval(() => self.postMessage(0), 33)'],
    { type: 'application/javascript' },
  ))
  const timer = new Worker(timerUrl)
  const stopTimer = () => { timer.terminate(); URL.revokeObjectURL(timerUrl) }
  run.onDispose(stopTimer)

  const HALF_FADE = FADE_DURATION_MS / 2
  let current = 0
  let finished = false

  const render = () => {
    if (run.cancelled || finished) return
    const elapsedMs = (audioCtx.currentTime - audioStartTime) * 1000

    const active = segments.findIndex((s) => elapsedMs >= s.startMs && elapsedMs < s.endMs)
    if (active >= 0) current = active
    const seg = segments[current]
    if (!seg) return

    const msIntoSegment = elapsedMs - seg.startMs
    const msBeforeEnd = seg.endMs - elapsedMs

    // ── CROSS-FADE LOGIC ──
    // Cross-fade window of FADE_DURATION_MS centered on each boundary.
    // Within [boundary - HALF_FADE, boundary + HALF_FADE] both the
    // outgoing and incoming segments are drawn with cos²/sin² alphas
    // that sum to 1 — so total brightness never dips. Outside the
    // window only the current segment is drawn at full alpha.
    const next = segments[current + 1]
    const prev = segments[current - 1]

    let primaryAlpha = 1
    let overlay: DisplaySegment | null = null
    let overlayAlpha = 0

    if (next && msBeforeEnd < HALF_FADE) {
      // We are in the LEAD-UP to the boundary between seg → next.
      // u: 0 at the start of the fade window (boundary - HALF_FADE),
      //    0.5 at the boundary itself.
      const u = (HALF_FADE - msBeforeEnd) / FADE_DURATION_MS
      primaryAlpha = Math.cos((Math.PI / 2) * u) ** 2
      overlayAlpha = Math.sin((Math.PI / 2) * u) ** 2
      overlay = next
    } else if (prev && msIntoSegment < HALF_FADE && prev.endMs >= seg.startMs - 1) {
      // We are in the AFTER part of the boundary between prev → seg.
      // u: 0.5 at the boundary itself, 1 at the end of the fade
      //    window (boundary + HALF_FADE).
      const u = 0.5 + msIntoSegment / FADE_DURATION_MS
      primaryAlpha = Math.sin((Math.PI / 2) * u) ** 2
      overlayAlpha = Math.cos((Math.PI / 2) * u) ** 2
      overlay = prev
    }

    // Primary segment: full frame. Overlay (if cross-fading): text only.
    draw(seg, primaryAlpha, elapsedMs)
    const overlayContent = overlay && toContent(overlay, verses)
    if (overlayContent) drawContent(ctx, canvas.width, style, overlayContent, overlayAlpha)

    onProgress(50 + Math.min(elapsedMs / durationMs, 1) * 48)
    if (elapsedMs >= durationMs) {
      finished = true
      stopTimer()
      // Let the recorder receive the last frames before it stops.
      setTimeout(() => { if (!run.cancelled) recorder.stop() }, 300)
    }
  }
  timer.onmessage = render

  return run.wait(recorded)
}

async function fetchAudio(run: ExportRun, audioCtx: AudioContext, url: string): Promise<AudioBuffer | null> {
  const resp = await fetch(url, { signal: run.signal })
  if (!resp.ok) return null
  return run.wait(audioCtx.decodeAudioData(await resp.arrayBuffer()))
}

const proxied = (url: string) => `/api/audio?url=${encodeURIComponent(url)}`

/** Runs one whole export. Returns a message for the user, or null. */
async function exportReel(
  run: ExportRun,
  options: ReelExportOptions,
  onProgress: (n: number) => void,
): Promise<string | null> {
  const { verses, style, qdcRecitationId, reciterFolder, surahId, startVerse, endVerse, includeIstiadha } = options

  const size = getExportSize()
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  // Frees the memory of the canvas (Safari keeps it for a long time).
  run.onDispose(() => { canvas.width = 0; canvas.height = 0 })
  const ctx = canvas.getContext('2d', { alpha: false })!

  onProgress(5)
  const audioCtx = new AudioContext({ sampleRate: 48000 })
  run.onDispose(() => { if (audioCtx.state !== 'closed') void audioCtx.close() })
  const decodedBuffers: AudioBuffer[] = []

  // QDC segments + matching per-verse audio URLs are fetched in
  // parallel for QDC-supported reciters. Using QDC's own audio
  // (verses.quran.com) instead of everyayah is critical when QDC
  // word timings are in play — those timings are derived from this
  // exact recording, so substituting everyayah causes the kind of
  // progressive drift seen with Sudais on Ayat al-Kursi.
  let qdcVerseTimings: Awaited<ReturnType<typeof fetchAudioSegments>> = []
  let qdcVerseAudioUrls = new Map<string, string>()
  if (qdcRecitationId) {
    console.log(`[audio-source] qdcRecitationId=${qdcRecitationId} — fetching QDC timings + URLs`)
    const [timings, urls] = await Promise.all([
      fetchAudioSegments(qdcRecitationId, surahId, startVerse, endVerse).catch((e) => {
        console.error('[audio-source] fetchAudioSegments FAILED:', e)
        return []
      }),
      fetchQDCVerseAudioUrls(qdcRecitationId, surahId, startVerse, endVerse).catch((e) => {
        console.error('[audio-source] fetchQDCVerseAudioUrls FAILED:', e)
        return new Map<string, string>()
      }),
    ])
    qdcVerseTimings = timings
    qdcVerseAudioUrls = urls
    console.log(`[audio-source] got ${timings.length} timings, ${urls.size} QDC URLs`)
    if (urls.size === 0) {
      console.warn('[audio-source] QDC URL map is EMPTY — will fall back to everyayah for all verses')
    }
  } else {
    console.log('[audio-source] qdcRecitationId is null — using everyayah for all verses')
  }

  // Local pre-computed segments (offline forced alignment) for verses
  // that QDC doesn't cover. We only consult them for verses where the
  // QDC timings are missing OR have empty segments — QDC is preferred
  // when it has data.
  const verseKeysNeedingLocal: string[] = []
  for (let v = startVerse; v <= endVerse; v++) {
    const vk = `${surahId}:${v}`
    const qdc = qdcVerseTimings.find((t) => t.verse_key === vk)
    if (!qdc || !qdc.segments || qdc.segments.length === 0) {
      verseKeysNeedingLocal.push(vk)
    }
  }
  if (verseKeysNeedingLocal.length > 0) {
    const localTimings = await fetchLocalSegments(reciterFolder, surahId, startVerse, endVerse).catch(() => [])
    if (localTimings.length > 0) {
      console.log(`[audio-source] loaded ${localTimings.length} local pre-computed timings from /segments/${reciterFolder}/${surahId}.json`)
      // Merge: local timings only used where QDC didn't already provide segments.
      const existing = new Set(qdcVerseTimings.filter(t => t.segments?.length).map(t => t.verse_key))
      for (const t of localTimings) {
        if (!existing.has(t.verse_key)) {
          // Drop verses outside the requested range (already filtered upstream).
          qdcVerseTimings = qdcVerseTimings.filter(x => x.verse_key !== t.verse_key)
          qdcVerseTimings.push(t)
        }
      }
    } else {
      console.log(`[audio-source] no local segments file at /segments/${reciterFolder}/${surahId}.json (would help: ${verseKeysNeedingLocal.join(', ')})`)
    }
  }

  let taawudhBuffer: AudioBuffer | null = null
  if (includeIstiadha) {
    try {
      taawudhBuffer = await fetchAudio(run, audioCtx, '/audio/taawwudh.mp3')
    } catch { run.throwIfCancelled() }
  }

  const needsBismillah = startVerse === 1 && surahId !== 1 && surahId !== 9
  let bismillahBuffer: AudioBuffer | null = null
  if (needsBismillah) {
    try {
      bismillahBuffer = await fetchAudio(
        run, audioCtx, proxied(`https://everyayah.com/data/${reciterFolder}/001001.mp3`),
      )
    } catch { run.throwIfCancelled() }
  }

  for (let i = startVerse; i <= endVerse; i++) {
    run.throwIfCancelled()
    const verseKey = `${surahId}:${i}`
    // Prefer QDC's own per-verse audio when available — guarantees
    // the audio matches the QDC segment timestamps exactly. Fall
    // back to everyayah for non-QDC reciters or if QDC's API is
    // missing this verse.
    const qdcUrl = qdcVerseAudioUrls.get(verseKey)
    let originalUrl: string
    let source: string
    if (qdcUrl) {
      originalUrl = qdcUrl
      source = 'QDC'
    } else {
      const filename = `${surahId.toString().padStart(3, '0')}${i.toString().padStart(3, '0')}.mp3`
      originalUrl = `https://everyayah.com/data/${reciterFolder}/${filename}`
      source = 'everyayah'
    }
    console.log(`[audio-source] V${verseKey} ← ${source}: ${originalUrl}`)
    const buffer = await fetchAudio(run, audioCtx, proxied(originalUrl))
    if (!buffer) throw new Error(`Failed to fetch audio for verse ${i}`)
    decodedBuffers.push(buffer)
    onProgress(5 + ((i - startVerse + 1) / (endVerse - startVerse + 1)) * 25)
  }

  if (bismillahBuffer) decodedBuffers.unshift(bismillahBuffer)
  if (taawudhBuffer) decodedBuffers.unshift(taawudhBuffer)
  run.throwIfCancelled()

  const sampleRate = audioCtx.sampleRate
  const totalSamples = decodedBuffers.reduce((s, b) => s + b.length, 0)
  const combined = audioCtx.createBuffer(2, totalSamples, sampleRate)
  let sampleOffset = 0, timeOffset = 0
  const rawTimings: Array<{ startMs: number; endMs: number }> = []

  for (const buf of decodedBuffers) {
    const durationMs = (buf.length / sampleRate) * 1000
    rawTimings.push({ startMs: timeOffset, endMs: timeOffset + durationMs })
    timeOffset += durationMs
    for (let ch = 0; ch < 2; ch++) {
      const srcCh = ch < buf.numberOfChannels ? ch : 0
      combined.getChannelData(ch).set(buf.getChannelData(srcCh), sampleOffset)
    }
    sampleOffset += buf.length
  }
  const totalDurationMs = timeOffset

  // ── Audio analysis ──
  const leadingSilences = decodedBuffers.map(buf => findLeadingSilenceMs(buf))
  const trailingSilences = decodedBuffers.map(buf => findTrailingSilenceMs(buf))

  const introTexts = [taawudhBuffer && TAAWUDH_TEXT, bismillahBuffer && BISMILLAH_TEXT].filter((t) => t !== null)
  const wordTimings = new Map(qdcVerseTimings.map((v) => [v.verse_key, v.segments ?? []]))
  const clips = rawTimings.map((raw, i): Clip => {
    const next = rawTimings[i + 1]
    const verseIndex = i - introTexts.length
    const timing = {
      startMs: raw.startMs + leadingSilences[i],
      endMs: next ? next.startMs + leadingSilences[i + 1] : totalDurationMs,
      fileStartMs: raw.startMs,
      recitationMs: Math.max(0, raw.endMs - raw.startMs - leadingSilences[i] - trailingSilences[i]),
      pauses: findInternalPauses(decodedBuffers[i]),
    }
    return verseIndex < 0
      ? { ...timing, introText: introTexts[i], wordTimings: [] }
      : { ...timing, verseIndex, wordTimings: wordTimings.get(verses[verseIndex]?.verse_key) ?? [] }
  })
  const displaySegments = buildDisplaySegments(clips, verses, style.displayMode)
  onProgress(35)

  const [backgroundImage] = await run.wait(Promise.all([
    loadBackgroundImage(style.background),
    loadReelFonts(style.calligraphyStyle),
  ]))
  onProgress(50)

  const mimeType = typeof canvas.captureStream === 'function' ? pickRecordingType() : null
  if (!mimeType) {
    await exportVerseImages(run, canvas, ctx, options, backgroundImage, onProgress)
    return RECORDING_UNSUPPORTED
  }

  let video: Blob
  try {
    video = await recordVideo({
      run, canvas, ctx, audioCtx, audio: combined, durationMs: totalDurationMs,
      segments: displaySegments, options, image: backgroundImage, mimeType,
      videoBitsPerSecond: size.videoBitsPerSecond, onProgress,
    })
  } catch (err) {
    run.throwIfCancelled()
    console.error('[video] recording failed:', err)
    await exportVerseImages(run, canvas, ctx, options, backgroundImage, onProgress)
    return RECORDING_FAILED
  }

  onProgress(98)
  const isMp4 = mimeType.startsWith('video/mp4')
  if (!isMp4) {
    try {
      const mod = await import('fix-webm-duration')
      const fix = mod.default ?? mod
      video = await run.wait(fix(video, totalDurationMs))
    } catch (e) { console.warn('[video] fix-webm-duration failed:', e) }
  }

  // Nothing is ever downloaded for a cancelled export.
  run.throwIfCancelled()
  downloadBlob(
    video,
    `quran-reel-${style.surahName.replace(/\s+/g, '-')}-${startVerse}-${endVerse}.${isMp4 ? 'mp4' : 'webm'}`,
  )
  return null
}


// ═══════════════════════════════════════════════════════════════════════
// MAIN HOOK
// ═══════════════════════════════════════════════════════════════════════

export function useVideoGenerator(): UseVideoGeneratorReturn {
  const [isGenerating, setIsGenerating] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const currentRun = useRef<ExportRun | null>(null)

  const generateVideo = useCallback(async (options: ReelExportOptions) => {
    currentRun.current?.cancel()
    const run = new ExportRun()
    currentRun.current = run

    setIsGenerating(true)
    setProgress(0)
    setError(null)

    let message: string | null = null
    try {
      message = await exportReel(run, options, (n) => {
        if (!run.cancelled) setProgress(n)
      })
    } catch (err) {
      if (!run.cancelled) {
        console.error('Video generation error:', err)
        message = err instanceof Error ? err.message : 'Failed to generate video'
      }
    } finally {
      run.dispose()
    }

    // A cancelled run no longer owns the screen: a newer one may be running.
    if (run.cancelled) return
    currentRun.current = null
    setProgress(100)
    setError(message)
    setIsGenerating(false)
  }, [])

  const cancelGeneration = useCallback(() => {
    currentRun.current?.cancel()
    currentRun.current = null
    setIsGenerating(false)
    setProgress(0)
  }, [])

  useEffect(() => () => currentRun.current?.cancel(), [])

  return { isGenerating, progress, error, generateVideo, cancelGeneration }
}
