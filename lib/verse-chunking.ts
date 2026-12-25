/** Splits long verses, and their translation, into parts that fit the screen. */

export interface VerseChunk {
  text: string
  isLastChunk: boolean
  chunkIndex: number
  totalChunks: number
  wordCount: number
  charCount: number
  /** The part ends on a stop sign, so the reciter pauses here. */
  endsWithWaqf: boolean
}

/**
 * Signs where the text may be cut:
 *   ۖ ۗ ۚ  stopping is allowed    ۘ  stopping is required
 *   ۛ      comes in pairs: stop at one of the two, never at both
 *
 * Left out on purpose: ۙ means "do not stop", and ۩ marks a prostration.
 */
const STOP_SIGNS = /[\u06D6\u06D7\u06D8\u06DA\u06DB]/
const DO_NOT_STOP = '\u06D9'
const PAIRED_STOP = '\u06DB'
const START_OF_HIZB = '\u06DE'

/** In the mushaf text these signs are separate "words" after the real word. */
const SIGN_ONLY = /^[\u06D6-\u06DC\u06E9]+$/

const MARKS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E4\u06E7-\u06E8\u06EA-\u06ED\u08D3-\u08E1\u08E3-\u08FF]/g

/** Joining words that belong to what comes next: never cut after them. */
const NEVER_LAST = new Set([
  'و', 'ف', 'ب', 'ك', 'ل', 'ولا', 'لا', 'ما', 'يا', 'إن', 'أن', 'هل', 'في', 'من', 'عن', 'على',
  'إلى', 'حتى', 'أو', 'ثم', 'إنما', 'إلا', 'فلا',
])

const tokens = (text: string) => text.split(/\s+/).filter(Boolean)
const countLetters = (text: string) => text.replace(MARKS, '').replace(/\s/g, '').length

interface MushafWord {
  word: string
  signs: string[]
  /** A stop sign follows, and the text can be cut there. */
  canStop: boolean
  /** The text must not be cut here, even when it is too long. */
  mustContinue: boolean
}

function readWords(text: string): MushafWord[] {
  const words: MushafWord[] = []
  for (const token of tokens(text)) {
    if (words.length > 0 && SIGN_ONLY.test(token)) words[words.length - 1].signs.push(token)
    else words.push({ word: token, signs: [], canStop: false, mustContinue: false })
  }

  let pairOpen = false
  for (const w of words) {
    const signs = w.signs.join('')
    if (signs.includes(PAIRED_STOP)) pairOpen = !pairOpen
    const firstOfPair = signs.includes(PAIRED_STOP) && pairOpen
    w.mustContinue =
      signs.includes(DO_NOT_STOP) || firstOfPair ||
      w.word === START_OF_HIZB || NEVER_LAST.has(w.word.replace(MARKS, ''))
    w.canStop = STOP_SIGNS.test(signs) && !signs.includes(DO_NOT_STOP) && !firstOfPair
  }
  return words
}

/**
 * Cuts a verse at its stop signs, and between words when a part gets longer
 * than `maxChars` letters. Joining the parts gives back the exact verse.
 */
export function splitVerse(verseText: string, maxChars = 90): VerseChunk[] {
  const words = readWords(verseText)
  const parts: MushafWord[][] = [[]]
  let letters = 0

  words.forEach((word, i) => {
    parts[parts.length - 1].push(word)
    letters += countLetters(word.word)
    if (i === words.length - 1 || words.length <= 2) return
    if (word.canStop || (letters >= maxChars && !word.mustContinue)) {
      parts.push([])
      letters = 0
    }
  })

  // One word alone on the screen looks wrong, unless a stop sign asks for it.
  const last = parts[parts.length - 1]
  const previous = parts[parts.length - 2]
  if (previous && last.length === 1 && !previous[previous.length - 1].canStop) {
    previous.push(...last)
    parts.pop()
  }

  return parts.map((part, i) => {
    const text = parts.length === 1
      ? verseText
      : part.map((w) => [w.word, ...w.signs].join(' ')).join(' ')
    return {
      text,
      isLastChunk: i === parts.length - 1,
      chunkIndex: i,
      totalChunks: parts.length,
      wordCount: tokens(text).length,
      charCount: countLetters(text),
      endsWithWaqf: part.length > 0 && part[part.length - 1].canStop,
    }
  })
}

/** How good it is to cut a translation after this word: 0 = not at all. */
function cutQuality(word: string): number {
  const end = word.replace(/["'”’»)\]]+$/, '')
  if (/[.!?;:؟؛۔]$/.test(end)) return 2
  if (/[,،]$/.test(end) || /^[-–—]+$/.test(word) || /[)\]]$/.test(word)) return 1
  return 0
}

/**
 * Divides a translation between the parts of its verse. Every part gets a share
 * as long as its Arabic text. The cut moves to nearby punctuation when there is
 * some. All words are kept, once and in order.
 */
export function splitTranslation(translation: string, chunks: VerseChunk[]): string[] {
  if (chunks.length <= 1) return [translation]
  const words = tokens(translation)
  const letters = chunks.map((c) => Math.max(1, c.charCount))
  const total = letters.reduce((sum, n) => sum + n, 0)
  // How far a cut may move: a third of an average part, at least 2 words.
  const reach = Math.max(2, Math.round(words.length / chunks.length / 3))

  const cuts = [0]
  let share = 0
  for (let i = 0; i < chunks.length - 1; i++) {
    share += letters[i]
    const target = Math.round((share / total) * words.length)
    // Leave at least one word for this part and for each part after it.
    const min = Math.min(cuts[i] + 1, words.length)
    const max = Math.max(min, words.length - (chunks.length - 1 - i))
    let best = Math.min(Math.max(target, min), max)
    let bestScore = 0
    for (let cut = Math.max(min, target - reach); cut <= Math.min(max, target + reach); cut++) {
      const quality = cutQuality(words[cut - 1] ?? '')
      const score = quality === 0 ? 0 : quality + 1 - Math.abs(cut - target) / (reach + 1)
      if (score > bestScore) {
        best = cut
        bestScore = score
      }
    }
    cuts.push(best)
  }
  cuts.push(words.length)

  return chunks.map((_, i) => words.slice(cuts[i], cuts[i + 1]).join(' '))
}
