/**
 * Decides what is on the screen at every moment of the video.
 *
 * Each audio clip becomes one or more segments. A long verse is cut into parts,
 * and each cut is placed where the reciter really is in the text.
 */

import type { Verse } from './quran-types'
import { cleanHtml } from './clean-text'
import { splitTranslation, splitVerse, type VerseChunk } from './verse-chunking'

/** Length of the cross-fade centered on each cut. */
export const FADE_DURATION_MS = 220

export interface DisplaySegment {
  type: 'intro' | 'verse'
  introText?: string
  verseIndex?: number
  /** Part of the verse to show. Left out = the whole verse. */
  text?: string
  /** Part of the translation to show. Left out = the whole translation. */
  translation?: string
  showMarker: boolean
  startMs: number
  endMs: number
}

export interface Pause {
  startMs: number
  endMs: number
}

export interface Clip {
  /** Set for the isti'adha and the basmala. */
  introText?: string
  /** Set for a verse: its place in the list of verses. */
  verseIndex?: number
  /** When the clip is on the screen, without the silence before the voice. */
  startMs: number
  endMs: number
  /** Where the audio file itself starts. */
  fileStartMs: number
  /** Length of the recitation, without silence before and after. */
  recitationMs: number
  /** Silences inside the recitation, counted from the start of the file. */
  pauses: Pause[]
  /** Word timings: [word position, start, end]. Empty when unknown. */
  wordTimings: number[][]
}

/** Time of each cut. `null` = no cut there, the two parts stay together. */
type Cuts = Array<number | null>

export function buildDisplaySegments(
  clips: Clip[],
  verses: Verse[],
  displayMode: 'minimal' | 'classic',
): DisplaySegment[] {
  return clips.flatMap((clip): DisplaySegment[] => {
    const { startMs, endMs, introText, verseIndex } = clip
    if (introText !== undefined) return [{ type: 'intro', introText, showMarker: false, startMs, endMs }]

    const verse = verseIndex === undefined ? undefined : verses[verseIndex]
    if (!verse) return []

    const chunks = splitVerse(verse.text_uthmani || '', displayMode === 'minimal' ? 80 : 90)
    if (chunks.length === 1) return [{ type: 'verse', verseIndex, showMarker: true, startMs, endMs }]

    const translations = splitTranslation(cleanHtml(verse.translations?.[0]?.text), chunks)
    const cuts = cutsFromWordTimings(clip, verse, chunks) ?? cutsFromPauses(clip, chunks)

    const segments: DisplaySegment[] = []
    let first = 0
    let from = startMs
    chunks.forEach((_, i) => {
      const last = i === chunks.length - 1
      const cut = last ? endMs : cuts[i]
      if (cut === null) return
      const whole = first === 0 && last
      segments.push({
        type: 'verse',
        verseIndex,
        text: whole ? undefined : chunks.slice(first, i + 1).map((c) => c.text).join(' '),
        translation: whole ? undefined : translations.slice(first, i + 1).filter(Boolean).join(' '),
        showMarker: last,
        startMs: Math.max(from, startMs),
        endMs: Math.min(cut, endMs),
      })
      first = i + 1
      from = cut
    })
    return segments
  })
}

/**
 * Words as the timing data counts them: a stop sign belongs to the word before
 * it. ۞ belongs to the word after it, unless the API lists it as a word.
 */
function countWords(text: string, verse: Verse): number {
  const hizbIsWord = !!verse.words?.some((w) => w.text_uthmani?.trim() === '\u06DE')
  return text
    .split(/\s+/)
    .filter((t) => t && !/^[\u06D6-\u06DC\u06E9]+$/.test(t) && (hizbIsWord || t !== '\u06DE'))
    .length
}

/** Exact cuts, from the moment each word is recited. Null when not usable. */
function cutsFromWordTimings(clip: Clip, verse: Verse, chunks: VerseChunk[]): Cuts | null {
  // A reciter can repeat words: keep the whole span of each word.
  const words = new Map<number, Pause>()
  for (const timing of clip.wordTimings) {
    if (!Array.isArray(timing) || timing.length < 3) continue
    const [position, startMs, endMs] = timing
    const known = words.get(position)
    words.set(position, {
      startMs: Math.min(known?.startMs ?? startMs, startMs),
      endMs: Math.max(known?.endMs ?? endMs, endMs),
    })
  }
  if (words.size === 0) return null

  const positions = [...words.keys()]
  const recitationStart = words.get(Math.min(...positions))!.startMs
  const recitationMs = words.get(Math.max(...positions))!.endMs - recitationStart

  // The timings and the audio must come from the same recording. When their
  // lengths differ by more than 30%, the timings are not for this file.
  const scale = recitationMs > 0 ? clip.recitationMs / recitationMs : 0
  if (scale <= 0.7 || scale >= 1.3) return null

  const REAL_PAUSE_MS = 400
  let lastWord = 0
  return chunks.slice(0, -1).map((chunk) => {
    lastWord += countWords(chunk.text, verse)
    const current = words.get(lastWord) ?? words.get(lastWord - 1) ?? words.get(lastWord - 2)
    const next = words.get(lastWord + 1)

    let cut: number
    if (current && (!next || next.startMs - current.endMs > REAL_PAUSE_MS)) {
      // The reciter stops: show the next part early, during the silence.
      cut = current.endMs
    } else if (next) {
      // The reciter goes on: finish the fade exactly when the next word starts.
      cut = next.startMs - FADE_DURATION_MS / 2 / scale
    } else {
      return null
    }
    return clip.startMs + (cut - recitationStart) * scale
  })
}

/** Estimated cuts: by length of text, moved to the silences that are near. */
function cutsFromPauses(clip: Clip, chunks: VerseChunk[]): Cuts {
  const durationMs = clip.endMs - clip.startMs
  // Reciters take longer on a part that ends with a stop.
  const STOP_BONUS_LETTERS = 11
  const weights = chunks.map((c) => c.charCount + (c.endsWithWaqf ? STOP_BONUS_LETTERS : 0))
  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || 1
  let sum = 0
  const expected = weights.slice(0, -1).map((w) => (sum += w) / totalWeight)
  const estimate = (i: number) => clip.startMs + expected[i] * durationMs

  // Real stops last at least 200 ms. Shorter silences are mostly noise, unless
  // all the pauses of this reciter are short.
  const longest = Math.max(0, ...clip.pauses.map((p) => p.endMs - p.startMs))
  const pauses = clip.pauses
    .filter((p) => p.endMs - p.startMs >= Math.min(200, longest * 0.4))
    .map((p) => {
      const startMs = clip.fileStartMs + p.startMs
      const endMs = clip.fileStartMs + p.endMs
      const place = ((startMs + endMs) / 2 - clip.startMs) / durationMs
      return { startMs, endMs, place: Math.max(0, Math.min(1, place)) }
    })
  if (pauses.length === 0) return expected.map((_, i) => estimate(i))

  // Give each silence to the nearest cut, when it is near enough.
  const MAX_DISTANCE = 0.13
  const chosen: Array<{ pause: (typeof pauses)[number]; distance: number } | null> = expected.map(() => null)
  for (const pause of pauses) {
    let nearest = 0
    expected.forEach((place, i) => {
      if (Math.abs(pause.place - place) < Math.abs(pause.place - expected[nearest])) nearest = i
    })
    const distance = Math.abs(pause.place - expected[nearest])
    const known = chosen[nearest]
    if (distance < MAX_DISTANCE && (!known || distance < known.distance)) chosen[nearest] = { pause, distance }
  }

  // Cuts must stay in order: of two that cross, keep the closer match.
  for (let i = 1; i < chosen.length; i++) {
    const before = chosen[i - 1]
    const after = chosen[i]
    if (before && after && after.pause.startMs <= before.pause.endMs) {
      chosen[before.distance > after.distance ? i - 1 : i] = null
    }
  }

  return chunks.slice(0, -1).map((chunk, i) => {
    // Without a stop sign the reciter goes on, so the parts stay together.
    if (!chunk.endsWithWaqf) return null
    const match = chosen[i]
    return match ? (match.pause.startMs + match.pause.endMs) / 2 : estimate(i)
  })
}
