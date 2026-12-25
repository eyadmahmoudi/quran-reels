'use client'

import { useState, useCallback, useEffect, useRef } from 'react'
import type { Verse, Word } from '@/lib/quran-types'
import { splitVerseByWordTimings, splitTranslation } from '@/lib/verse-chunking'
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

interface DisplaySegment {
  type: 'intro' | 'verse-chunk'
  introText?: string
  verseIndex?: number
  chunkText?: string
  showMarker: boolean
  showTranslationForChunk: boolean
  translationChunkText?: string
  startMs: number
  endMs: number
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
// DISPLAY SEGMENT BUILDING — POSITION-MATCHED AUDIO PAUSES
// ═══════════════════════════════════════════════════════════════════════

const ARABIC_MARKS_FOR_MATCH = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E4\u06E7-\u06E8\u06EA-\u06ED\u08D3-\u08E1\u08E3-\u08FF]/g

function stripHtmlTags(text: string): string {
  return text.replace(/<[^>]+>/g, '')
}

function normalizeArabicWordToken(token: string): string {
  return token
    .replace(ARABIC_MARKS_FOR_MATCH, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/\s+/g, '')
    .trim()
}

function cleanJoinedTranslation(text: string): string {
  let s = text.replace(/\s+/g, ' ').trim()
  s = s.replace(/\s+,/g, ',')
  s = s.replace(/,\s*/g, ', ')
  s = s.replace(/\s+\./g, '.')
  s = s.replace(/\(\s+/g, '(')
  s = s.replace(/\s+\)/g, ')')
  return s.trim()
}

function getContentWords(verse: Verse): Word[] {
  return (verse.words ?? []).filter(w => w.char_type_name === 'word')
}

function translationFromArabicGroupText(
  verse: Verse,
  arabicGroupText: string,
  proportionalFallback: string
): string {
  const contentWords = getContentWords(verse)
  const chunkTokens = arabicGroupText.split(/\s+/).filter(Boolean)
  if (contentWords.length === 0 || chunkTokens.length === 0) {
    return proportionalFallback.trim()
  }

  const normChunk = chunkTokens.map(normalizeArabicWordToken).filter(t => t.length > 0)
  if (normChunk.length === 0) return proportionalFallback.trim()

  const normVerse = contentWords.map(w => normalizeArabicWordToken(w.text_uthmani))

  for (let i = 0; i <= normVerse.length - normChunk.length; i++) {
    let match = true
    for (let j = 0; j < normChunk.length; j++) {
      if (normVerse[i + j] !== normChunk[j]) {
        match = false
        break
      }
    }
    if (!match) continue

    const parts: string[] = []
    for (let k = 0; k < normChunk.length; k++) {
      const w = contentWords[i + k]
      const raw = w.translation?.text
      if (raw && raw.trim()) parts.push(stripHtmlTags(raw).trim())
    }
    if (parts.length === 0) continue
    return cleanJoinedTranslation(parts.join(' '))
  }

  return proportionalFallback.trim()
}

function buildGroupTranslationText(
  verse: Verse,
  arabicGroupText: string,
  chunkIndices: number[],
  chunks: ReturnType<typeof splitVerseByWordTimings>,
  translationChunks: string[]
): string {
  const proportionalFallback = chunkIndices
    .map(ci => translationChunks[chunks[ci].chunkIndex] || '')
    .join(' ')
    .trim()

  if (!verse.words?.length) return proportionalFallback

  const wbw = translationFromArabicGroupText(verse, arabicGroupText, proportionalFallback)
  return wbw || proportionalFallback
}

interface QDCVerseInfo {
  segments: number[][]
  timestamp_from: number
  timestamp_to: number
}

function buildDisplaySegments(
  verseTimings: Array<{ startMs: number; endMs: number }>,
  verses: Verse[],
  introOffset: number,
  taawudhIdx: number,
  bismillahIdx: number,
  taawudhText: string,
  bismillahText: string,
  displayMode: 'minimal' | 'classic',
  showTranslation: boolean,
  perBufferPauses: Array<Array<{ startMs: number; endMs: number }>>,
  rawTimings: Array<{ startMs: number; endMs: number }>,
  qdcInfoByDisplayIndex: Array<QDCVerseInfo | null>,
  bufferRecitationDurations: number[]
): DisplaySegment[] {
  const segments: DisplaySegment[] = []
  const WAQF_BONUS_CHARS = 11

  for (let i = 0; i < verseTimings.length; i++) {
    const timing = verseTimings[i]

    if (i === taawudhIdx) {
      segments.push({ type: 'intro', introText: taawudhText, showMarker: false, showTranslationForChunk: false, startMs: timing.startMs, endMs: timing.endMs })
      continue
    }
    if (i === bismillahIdx) {
      segments.push({ type: 'intro', introText: bismillahText, showMarker: false, showTranslationForChunk: false, startMs: timing.startMs, endMs: timing.endMs })
      continue
    }

    const verseArrayIdx = i - introOffset
    if (verseArrayIdx < 0 || verseArrayIdx >= verses.length) continue

    const verse = verses[verseArrayIdx]
    const verseText = verse.text_uthmani || ''
    const maxChars = displayMode === 'minimal' ? 80 : 90

    const chunks = splitVerseByWordTimings(verseText, null, maxChars)
    const fullTranslation = verse.translations?.[0]?.text?.replace(/<[^>]+>/g, '') ?? ''
    const translationChunks = splitTranslation(fullTranslation, chunks)

    if (chunks.length === 1) {
      segments.push({
        type: 'verse-chunk', verseIndex: verseArrayIdx, chunkText: undefined,
        showMarker: true, showTranslationForChunk: showTranslation,
        translationChunkText: undefined,
        startMs: timing.startMs, endMs: timing.endMs,
      })
      continue
    }

    const verseDuration = timing.endMs - timing.startMs
    const numBoundaries = chunks.length - 1

    const weights = chunks.map(c =>
      c.charCount + (c.endsWithWaqf ? WAQF_BONUS_CHARS : 0)
    )
    const totalWeight = weights.reduce((s, w) => s + w, 0) || 1

    const textBoundaries: number[] = []
    let cumW = 0
    for (let j = 0; j < numBoundaries; j++) {
      cumW += weights[j]
      textBoundaries.push(cumW / totalWeight)
    }

    const bufferPauses = perBufferPauses[i] ?? []
    const rawStart = rawTimings[i].startMs
    const qdcInfo = qdcInfoByDisplayIndex[i] ?? null

    // ── QDC WORD-TIMING PATH ──
    // When QDC per-word segments exist, use them to derive exact chunk
    // boundaries. This is the YouTube-subtitle-style behaviour: each chunk's
    // boundary is set to the moment its last word ends in the recitation.
    // Falls back to pause heuristic when QDC data is absent (e.g., Mohamed
    // Ayoub) or when scaling is sanity-check-failing.
    if (qdcInfo && qdcInfo.segments.length > 0 && numBoundaries > 0) {
      // Build word-position → {startMs, endMs} (last occurrence wins; for
      // repeated recitations like Mishari, span over all occurrences).
      const qdcSegMap = new Map<number, { startMs: number; endMs: number }>()
      for (const seg of qdcInfo.segments) {
        if (!Array.isArray(seg) || seg.length < 3) continue
        const [pos, sMs, eMs] = seg
        const existing = qdcSegMap.get(pos)
        if (!existing) {
          qdcSegMap.set(pos, { startMs: sMs, endMs: eMs })
        } else {
          qdcSegMap.set(pos, {
            startMs: Math.min(existing.startMs, sMs),
            endMs: Math.max(existing.endMs, eMs),
          })
        }
      }

      // QDC recitation span (use first/last actual segment, not timestamp_from/to,
      // to avoid any leading/trailing silence baked into chapter timestamps).
      const segPositions = [...qdcSegMap.keys()].sort((a, b) => a - b)
      const firstPos = segPositions[0]
      const lastPos = segPositions[segPositions.length - 1]
      const qdcRecStart = qdcSegMap.get(firstPos)!.startMs
      const qdcRecEnd = qdcSegMap.get(lastPos)!.endMs
      const qdcRecDur = qdcRecEnd - qdcRecStart

      // verseTimings[i].startMs is post-leading-silence; bufferRecitationDurations[i]
      // is the active recitation length (excludes both leading and trailing silence).
      const bufRecStart = verseTimings[i].startMs
      const bufRecDur = bufferRecitationDurations[i] ?? 0
      const scale = qdcRecDur > 0 && bufRecDur > 0 ? bufRecDur / qdcRecDur : 0

      // Sanity check: same recording across CDNs should be within ±20% tempo.
      const scaleOk = scale > 0.7 && scale < 1.3

      if (scaleOk) {
        // Compute cumulative QDC word position at end of each chunk.
        //
        // CRITICAL: QDC's word indexing TREATS WA9F MARKS AS PART OF THE
        // PRECEDING WORD. Their API returns words like "ٱلْقَيُّومُ ۚ" as
        // a single word entry. But the Uthmani text has the wa9f mark
        // space-separated, so chunk.wordCount (from text.split(' ')) is
        // inflated by 1 for every wa9f mark in the chunk. Without this
        // adjustment, our chunkEndWordPos overshoots QDC's last word
        // position, producing missing boundaries and 0-duration final
        // chunks (the Sudais Ayat al-Kursi missing-last-chunk bug).
        //
        // We count tokens that are not pure wa9f marks. The wa9f code
        // points covered: U+06D6..U+06DB (small high marks) and U+06E9
        // (sajdah). The string is also stripped of zero-width / control
        // chars before the test in case the API attaches them.
        const isPureWaqfToken = (t: string): boolean => {
          const cleaned = t.replace(/[\s‌-‏­؜]/g, '')
          if (cleaned.length === 0) return false
          for (const ch of cleaned) {
            const cp = ch.codePointAt(0)!
            if (!((cp >= 0x06D6 && cp <= 0x06DB) || cp === 0x06E9)) return false
          }
          return true
        }
        const countQdcWords = (text: string): number =>
          text.split(' ').filter(t => t.length > 0 && !isPureWaqfToken(t)).length

        const chunkEndWordPos: number[] = []
        let cum = 0
        for (const c of chunks) {
          cum += countQdcWords(c.text)
          chunkEndWordPos.push(cum)
        }
        console.log(`[sync] V${verseArrayIdx} QDC word mapping: ${chunks.length} chunks → cum positions ${chunkEndWordPos.join(',')} (last QDC pos in segments: ${lastPos})`)

        const qdcBoundaries: Array<{ startMs: number; endMs: number } | null> = []
        const FALLBACK_HALF_WIDTH_MS = 60
        // Always honor every wa9f boundary — never merge. For each boundary
        // we choose between two timing strategies based on the inter-word
        // gap reported by QDC:
        //
        //   - gap > REAL_PAUSE_GAP_MS  → "pause" mode: anchor at the start
        //     of the silence. The new chunk becomes visible early in the
        //     pause, giving the viewer reading time.
        //
        //   - otherwise                → "connected" mode: lead the
        //     boundary by HALF_FADE so the cross-fade COMPLETES right when
        //     the next word becomes audible (covers both brief wa9fs and
        //     truly read-through phrases).
        const HALF_FADE_QDC = FADE_DURATION_MS / 2
        const REAL_PAUSE_GAP_MS = 400
        let allFound = true
        for (let k = 0; k < numBoundaries; k++) {
          const lastWordPos = chunkEndWordPos[k]
          const nextWordPos = lastWordPos + 1

          let curEntry = qdcSegMap.get(lastWordPos)
          let foundPos = lastWordPos
          for (let back = 1; back <= 2 && !curEntry; back++) {
            curEntry = qdcSegMap.get(lastWordPos - back)
            foundPos = lastWordPos - back
          }
          const nextEntry = qdcSegMap.get(nextWordPos)

          let qdcEventMs: number | null = null
          let mode: 'pause' | 'connected' | 'curr-only' | 'next-only' | 'miss'
          const gap = curEntry && nextEntry
            ? nextEntry.startMs - curEntry.endMs
            : Number.POSITIVE_INFINITY

          if (curEntry && nextEntry && gap > REAL_PAUSE_GAP_MS) {
            qdcEventMs = curEntry.endMs
            mode = 'pause'
          } else if (nextEntry) {
            qdcEventMs = nextEntry.startMs - HALF_FADE_QDC / scale
            mode = 'connected'
          } else if (curEntry) {
            qdcEventMs = curEntry.endMs
            mode = 'curr-only'
          } else {
            mode = 'miss'
          }

          if (qdcEventMs === null) {
            qdcBoundaries.push(null)
            allFound = false
            console.log(`[sync] V${verseArrayIdx} boundary ${k} mode=${mode}`)
            continue
          }

          const relativeQdcMs = qdcEventMs - qdcRecStart
          const bufferMs = bufRecStart + relativeQdcMs * scale
          qdcBoundaries.push({
            startMs: bufferMs - FALLBACK_HALF_WIDTH_MS,
            endMs: bufferMs + FALLBACK_HALF_WIDTH_MS,
          })
          if (foundPos !== lastWordPos) {
            console.log(`[sync] V${verseArrayIdx} QDC: boundary ${k} word ${lastWordPos} missing, used word ${foundPos}`)
          }
          console.log(`[sync] V${verseArrayIdx} boundary ${k} mode=${mode} (gap=${gap === Number.POSITIVE_INFINITY ? 'n/a' : gap.toFixed(0)+'ms'}) @ ${(bufferMs/1000).toFixed(2)}s`)
        }

        console.log(`[sync] V${verseArrayIdx} QDC word-timing: scale=${scale.toFixed(3)}, ${qdcBoundaries.filter(b => b).length}/${numBoundaries} boundaries derived${allFound ? '' : ' (some fallbacks needed)'}`)

        // Build display groups directly: each chunk is its own group when
        // we have a boundary; merge orphans into next chunk if a boundary
        // is missing.
        type DisplayGroup = {
          chunkIndices: number[]
          text: string
          isLast: boolean
          translationText: string
        }

        const displayGroups: DisplayGroup[] = []
        const activeBoundaries: Array<{ startMs: number; endMs: number }> = []
        let currentGroupIndices: number[] = [0]

        for (let b = 0; b < numBoundaries; b++) {
          if (qdcBoundaries[b] !== null) {
            const groupText = currentGroupIndices.map(ci => chunks[ci].text).join(' ')
            const groupTranslation = buildGroupTranslationText(
              verse, groupText, currentGroupIndices, chunks, translationChunks
            )
            displayGroups.push({
              chunkIndices: [...currentGroupIndices],
              text: groupText,
              isLast: false,
              translationText: groupTranslation,
            })
            activeBoundaries.push(qdcBoundaries[b]!)
            currentGroupIndices = [b + 1]
          } else {
            currentGroupIndices.push(b + 1)
          }
        }

        const finalGroupText = currentGroupIndices.map(ci => chunks[ci].text).join(' ')
        const finalGroupTranslation = buildGroupTranslationText(
          verse, finalGroupText, currentGroupIndices, chunks, translationChunks
        )
        displayGroups.push({
          chunkIndices: [...currentGroupIndices],
          text: finalGroupText,
          isLast: true,
          translationText: finalGroupTranslation,
        })

        for (let g = 0; g < displayGroups.length; g++) {
          const group = displayGroups[g]
          const startMs = g === 0
            ? timing.startMs
            : (activeBoundaries[g - 1].startMs + activeBoundaries[g - 1].endMs) / 2
          const endMs = g === displayGroups.length - 1
            ? timing.endMs
            : (activeBoundaries[g].startMs + activeBoundaries[g].endMs) / 2
          const isFullVerse = group.chunkIndices.length === chunks.length

          segments.push({
            type: 'verse-chunk',
            verseIndex: verseArrayIdx,
            chunkText: isFullVerse ? undefined : group.text,
            showMarker: group.isLast,
            showTranslationForChunk: showTranslation,
            translationChunkText: isFullVerse ? undefined : group.translationText,
            startMs: Math.max(startMs, timing.startMs),
            endMs: Math.min(endMs, timing.endMs),
          })
        }

        continue
      } else {
        console.warn(`[sync] V${verseArrayIdx} QDC scale=${scale.toFixed(3)} out of [0.7, 1.3]; falling back to pause heuristic`)
      }
    }

    // Filter detected pauses for assignment. A real wa9f from any
    // EveryAyah reciter is at least ~200ms; shorter "pauses" returned
    // by findInternalPauses are usually noise (mp3 compression
    // artifacts, brief intra-word gaps, end-of-file decay) and should
    // not be assigned to text boundaries. Mohamed Ayyoub on Ayat
    // al-Kursi triggered this: a 142ms artifact at 99% of the verse
    // got matched to the last boundary, dragging the final chunk swap
    // to 67.10s and leaving "وَهُوَ ٱلْعَلِىُّ ٱلْعَظِيمُ" only 0.6s of
    // display time while the audio recited it for ~3s prior.
    //
    // We accept a pause if EITHER:
    //   - duration >= 200ms absolute (Nasser-style brief wa9fs), OR
    //   - duration >= 40% of the longest pause in this buffer
    //     (so a reciter with 800ms pauses still keeps a 320ms one)
    const longestPauseMs = bufferPauses.reduce(
      (max, p) => Math.max(max, p.endMs - p.startMs), 0
    )
    const MIN_PAUSE_ABS_MS = 200
    const MIN_PAUSE_REL_FACTOR = 0.4
    const filteredBufferPauses = bufferPauses.filter(p => {
      const dur = p.endMs - p.startMs
      return dur >= MIN_PAUSE_ABS_MS || dur >= longestPauseMs * MIN_PAUSE_REL_FACTOR
    })
    if (filteredBufferPauses.length !== bufferPauses.length) {
      const rejected = bufferPauses
        .filter(p => !filteredBufferPauses.includes(p))
        .map(p => `${(p.endMs - p.startMs).toFixed(0)}ms`)
        .join(', ')
      console.log(`[sync] V${verseArrayIdx} rejected ${bufferPauses.length - filteredBufferPauses.length} short pause(s): ${rejected} (longest=${longestPauseMs.toFixed(0)}ms)`)
    }

    const pauseProportions = filteredBufferPauses.map(p => {
      const midMs = (p.startMs + p.endMs) / 2
      const relativeMs = (rawStart + midMs) - timing.startMs
      return {
        proportion: Math.max(0, Math.min(1, relativeMs / verseDuration)),
        transitionMs: rawStart + p.startMs,
        resumeMs: rawStart + p.endMs,
      }
    })

    if (pauseProportions.length > 0 && numBoundaries > 0) {
      const boundaryAssignment: Array<{ pauseIdx: number; dist: number } | null> =
        new Array(numBoundaries).fill(null)

      const MAX_PAUSE_TO_BOUNDARY_DIST = 0.13

      for (let pi = 0; pi < pauseProportions.length; pi++) {
        let bestBoundary = -1
        let bestDist = Number.POSITIVE_INFINITY

        for (let k = 0; k < numBoundaries; k++) {
          const dist = Math.abs(pauseProportions[pi].proportion - textBoundaries[k])
          if (dist < bestDist) {
            bestDist = dist
            bestBoundary = k
          }
        }

        if (bestBoundary >= 0 && bestDist < MAX_PAUSE_TO_BOUNDARY_DIST) {
          const existing = boundaryAssignment[bestBoundary]
          if (!existing || bestDist < existing.dist) {
            boundaryAssignment[bestBoundary] = { pauseIdx: pi, dist: bestDist }
          }
        }
      }

      for (let k = 1; k < numBoundaries; k++) {
        const prev = boundaryAssignment[k - 1]
        const curr = boundaryAssignment[k]
        if (prev && curr) {
          if (pauseProportions[curr.pauseIdx].transitionMs <=
              pauseProportions[prev.pauseIdx].resumeMs) {
            if (prev.dist > curr.dist) {
              boundaryAssignment[k - 1] = null
            } else {
              boundaryAssignment[k] = null
            }
          }
        }
      }

      const selectedBoundaries: Array<{ startMs: number; endMs: number } | null> =
        boundaryAssignment.map(a => {
          if (!a) return null
          return {
            startMs: pauseProportions[a.pauseIdx].transitionMs,
            endMs: pauseProportions[a.pauseIdx].resumeMs,
          }
        })

      console.log(`[sync] V${verseArrayIdx} pause assignment (${pauseProportions.length} pauses, ${numBoundaries} boundaries):`)
      for (let k = 0; k < numBoundaries; k++) {
        const a = boundaryAssignment[k]
        if (a) {
          console.log(`  Boundary ${k} (text@${(textBoundaries[k]*100).toFixed(1)}%) ← Pause@${(pauseProportions[a.pauseIdx].proportion*100).toFixed(1)}% (dist ${(a.dist*100).toFixed(1)}%)`)
        } else {
          console.log(`  Boundary ${k} (text@${(textBoundaries[k]*100).toFixed(1)}%) ← PROPORTIONAL (no close pause)`)
        }
      }

      // For chunks ending in a waqf mark, the screen MUST advance at that
      // boundary even if pause-detection missed the audio gap. Reciters like
      // Mohamed Ayoub have short waqf pauses (~150ms) that fall below
      // findInternalPauses' 250ms threshold, which previously caused the
      // boundary to be dropped and the next chunk to be merged into the
      // current display group — making the screen lag one chunk behind the
      // audio. When that happens, fall back to a text-proportional transition.
      const SYNTHETIC_PAUSE_HALF_WIDTH_MS = 80
      const effectiveBoundaries = selectedBoundaries.map((b, idx) => {
        if (!chunks[idx].endsWithWaqf) return null
        if (b !== null) return b
        const propTimeMs = timing.startMs + textBoundaries[idx] * verseDuration
        console.log(`[sync] V${verseArrayIdx} boundary ${idx} (text@${(textBoundaries[idx]*100).toFixed(1)}%): no pause detected, using proportional time ${(propTimeMs/1000).toFixed(2)}s`)
        return {
          startMs: propTimeMs - SYNTHETIC_PAUSE_HALF_WIDTH_MS,
          endMs: propTimeMs + SYNTHETIC_PAUSE_HALF_WIDTH_MS,
        }
      })

      type DisplayGroup = {
        chunkIndices: number[]
        text: string
        isLast: boolean
        translationText: string
      }

      const displayGroups: DisplayGroup[] = []
      const activePauses: Array<{ startMs: number; endMs: number }> = []
      let currentGroupIndices: number[] = [0]

      for (let b = 0; b < numBoundaries; b++) {
        if (effectiveBoundaries[b] !== null) {
          const groupText = currentGroupIndices.map(ci => chunks[ci].text).join(' ')
          const groupTranslation = buildGroupTranslationText(
            verse, groupText, currentGroupIndices, chunks, translationChunks
          )

          displayGroups.push({
            chunkIndices: [...currentGroupIndices],
            text: groupText,
            isLast: false,
            translationText: groupTranslation,
          })
          activePauses.push(effectiveBoundaries[b]!)
          currentGroupIndices = [b + 1]
        } else {
          currentGroupIndices.push(b + 1)
        }
      }

      const finalGroupText = currentGroupIndices.map(ci => chunks[ci].text).join(' ')
      const finalGroupTranslation = buildGroupTranslationText(
        verse, finalGroupText, currentGroupIndices, chunks, translationChunks
      )
      displayGroups.push({
        chunkIndices: [...currentGroupIndices],
        text: finalGroupText,
        isLast: true,
        translationText: finalGroupTranslation,
      })

      console.log(`[sync] V${verseArrayIdx} waqf+pause merge: ${chunks.length} text chunks -> ${displayGroups.length} display groups`)

      for (let g = 0; g < displayGroups.length; g++) {
        const group = displayGroups[g]
        const startMs = g === 0
          ? timing.startMs
          : (activePauses[g - 1].startMs + activePauses[g - 1].endMs) / 2
        const endMs = g === displayGroups.length - 1
          ? timing.endMs
          : (activePauses[g].startMs + activePauses[g].endMs) / 2
        const isFullVerse = group.chunkIndices.length === chunks.length

        segments.push({
          type: 'verse-chunk',
          verseIndex: verseArrayIdx,
          chunkText: isFullVerse ? undefined : group.text,
          showMarker: group.isLast,
          showTranslationForChunk: showTranslation,
          translationChunkText: isFullVerse ? undefined : group.translationText,
          startMs: Math.max(startMs, timing.startMs),
          endMs: Math.min(endMs, timing.endMs),
        })
      }

    } else if (numBoundaries > 0) {
      // ── PROPORTIONAL FALLBACK ──
      // No QDC data AND no internal pauses detected — but the verse text
      // is long enough to need multiple chunks. Without this branch we
      // would degrade to "show full verse" (the previous Nasser Al-Qatami
      // behavior). Instead, distribute boundaries proportionally across
      // the verse using the same character-weighted positions the pause
      // assignment uses.
      const FALLBACK_HALF_WIDTH_MS = 60
      const proportionalBoundaries = textBoundaries.map(p => {
        const ms = timing.startMs + p * verseDuration
        return { startMs: ms - FALLBACK_HALF_WIDTH_MS, endMs: ms + FALLBACK_HALF_WIDTH_MS }
      })

      console.log(`[sync] V${verseArrayIdx} no pauses detected; using proportional fallback for ${chunks.length} chunks`)

      for (let g = 0; g < chunks.length; g++) {
        const startMs = g === 0
          ? timing.startMs
          : (proportionalBoundaries[g - 1].startMs + proportionalBoundaries[g - 1].endMs) / 2
        const endMs = g === chunks.length - 1
          ? timing.endMs
          : (proportionalBoundaries[g].startMs + proportionalBoundaries[g].endMs) / 2

        segments.push({
          type: 'verse-chunk',
          verseIndex: verseArrayIdx,
          chunkText: chunks[g].text,
          showMarker: g === chunks.length - 1,
          showTranslationForChunk: showTranslation,
          translationChunkText: translationChunks[g] || '',
          startMs: Math.max(startMs, timing.startMs),
          endMs: Math.min(endMs, timing.endMs),
        })
      }
    } else {
      segments.push({
        type: 'verse-chunk',
        verseIndex: verseArrayIdx,
        chunkText: undefined,
        showMarker: true,
        showTranslationForChunk: showTranslation,
        translationChunkText: undefined,
        startMs: timing.startMs,
        endMs: timing.endMs,
      })
    }
  }

  return segments
}


// ═══════════════════════════════════════════════════════════════════════
// EXPORT
// ═══════════════════════════════════════════════════════════════════════

// Cross-fade transition window centered on each segment boundary.
// Total transition time = FADE_DURATION_MS. Total brightness stays at 1.0
// throughout (no "blink") because outgoing/incoming alphas are cos²/sin²
// pair that always sums to 1.
const FADE_DURATION_MS = 220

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
    text: segment.chunkText,
    translation: segment.translationChunkText,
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
  const sampleRateMs = sampleRate / 1000
  const bufferRecitationDurations = decodedBuffers.map((buf, i) => {
    const totalMs = (buf.length / sampleRateMs)
    return Math.max(0, totalMs - leadingSilences[i] - trailingSilences[i])
  })
  const displayTimings = rawTimings.map((raw, i) => ({
    startMs: raw.startMs + leadingSilences[i],
    endMs: i < rawTimings.length - 1
      ? rawTimings[i + 1].startMs + leadingSilences[i + 1]
      : totalDurationMs,
  }))

  const perBufferPauses = decodedBuffers.map(buf => findInternalPauses(buf))

  perBufferPauses.forEach((pauses, i) => {
    if (pauses.length > 0) {
      console.log(`[sync] Buffer ${i}: ${pauses.length} pause(s):`,
        pauses.map(p => `${p.startMs.toFixed(0)}–${p.endMs.toFixed(0)}ms (${(p.endMs-p.startMs).toFixed(0)}ms)`).join(', '))
    }
  })
  onProgress(35)

  const [backgroundImage] = await run.wait(Promise.all([
    loadBackgroundImage(style.background),
    loadReelFonts(style.calligraphyStyle),
  ]))
  onProgress(40)

  const taawudhIdx = taawudhBuffer ? 0 : -1
  const bismillahIdx = bismillahBuffer ? (taawudhBuffer ? 1 : 0) : -1
  const introOffset = (taawudhBuffer ? 1 : 0) + (bismillahBuffer ? 1 : 0)
  const qdcByVerseKey = new Map(
    qdcVerseTimings.map((v) => [
      v.verse_key,
      {
        segments: v.segments || [],
        timestamp_from: v.timestamp_from,
        timestamp_to: v.timestamp_to,
      },
    ] as const)
  )
  const qdcInfoByDisplayIndex = displayTimings.map((_, i) => {
    const verseArrayIdx = i - introOffset
    if (verseArrayIdx < 0 || verseArrayIdx >= verses.length) return null
    const verseKey = verses[verseArrayIdx]?.verse_key
    return qdcByVerseKey.get(verseKey) || null
  })

  const displaySegments = buildDisplaySegments(
    displayTimings, verses, introOffset, taawudhIdx, bismillahIdx,
    TAAWUDH_TEXT, BISMILLAH_TEXT, style.displayMode, style.showTranslation,
    perBufferPauses, rawTimings, qdcInfoByDisplayIndex,
    bufferRecitationDurations
  )

  console.log('[sync] Display segments:')
  displaySegments.forEach((seg, idx) => {
    const dur = ((seg.endMs - seg.startMs) / 1000).toFixed(1)
    const label = seg.type === 'intro' ? 'INTRO'
      : `V${seg.verseIndex} "${(seg.chunkText ?? '(full)').slice(0, 25)}…"`
    console.log(`  [${idx}] ${(seg.startMs/1000).toFixed(2)}s–${(seg.endMs/1000).toFixed(2)}s (${dur}s) ${label}`)
  })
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
