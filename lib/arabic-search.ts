/**
 * Arabic search in the Quran. Server only: it holds the whole text.
 *
 * Search works word by word. The mushaf writes many words with a small alef
 * (ٱلرَّحْمَـٰنِ) that people type as الرحمن, or as a full alef (ٱلْعَـٰلَمِينَ → العالمين).
 * So every mushaf word is compared in both spellings. It is also compared with the
 * hamza of today: يَسْـَٔلُونَكَ → يسألونك.
 */

import { VERSES } from './verses'

const MARKS = /[\u0610-\u061A\u0640\u064B-\u065F\u06D6-\u06ED\u08D3-\u08FF\u200c-\u200f]/g

const letters = (s: string) => s
  .replace(/آ|ءا/g, 'ا').replace(/[ٱأإ]/g, 'ا').replace(/ؤ|ئ(?=و)/g, 'و').replace(/ئ/g, 'ي')
  .replace(/ء/g, '').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/وو/g, 'و').replace(/يي/g, 'ي')

/** The text without diacritics and stop signs. */
export const removeMarks = (text: string): string =>
  text.replace(/\u0670/g, 'ا').replace(MARKS, '').replace(/\s+/g, ' ').trim()

/**
 * The mushaf often writes a hamza without a letter under it: يَسْـَٔلُونَ, أَفْـِٔدَة, ٱلرُّءْيَا.
 * Today it has one: يسألون, أفئدة, الرؤيا. The vowels before and after it tell which.
 * After a long vowel (U+0653) it needs none. An alef that is not read (U+06DF) goes away.
 */
const todaySpelling = (word: string): string => word
  .replace(/ا\u06DF(?=[\u0621-\u064A])/g, '')
  .replace(/([\u064B-\u0653]*)\u0640?[\u0654\u0655]([\u064B-\u0652]?)|([\u064E-\u0650])ء([\u064B-\u0652]?)/g, (_, ...groups) => {
    const vowels = groups.slice(0, 4).join('')
    if (vowels.includes('\u0653')) return ''
    if (/[\u064D\u0650]/.test(vowels)) return 'ي'
    return /[\u064C\u064F]/.test(vowels) ? 'و' : 'ا'
  })

/** The spellings of a mushaf word: as written and as today, with every small alef written out or left out. */
export function forms(word: string): string[] {
  const w = word.replace(/و\u0670/g, '\u0670').replace(/ى\u0670/g, 'ى')
  return [...new Set([w, todaySpelling(w)].flatMap((spelling) => [
    letters(spelling.replace(/\u0670/g, 'ا').replace(MARKS, '')),
    letters(spelling.replace(/\u0670/g, '').replace(MARKS, '')),
  ]))].filter(Boolean)
}

export const queryWords = (q: string): string[] =>
  letters(q.replace(/\u0670/g, '').replace(MARKS, ''))
    .replace(/(^|\s)يا\s+/g, '$1يا').trim().split(/\s+/).filter(Boolean)
    // The mushaf writes both with one letter less: ٱلَّيْلِ, فَسْـَٔلُوٓا۟ (فاسألوا).
    .map((w) => w.replace(/^([وفبك]?)الليل/, '$1اليل').replace(/^([وف])اسال/, '$1سال'))

/** A real word: its spellings, and its place between the spaces of the text. */
interface Word {
  forms: string[]
  token: number
}

/** Leaves out the stop signs that stand alone: they have no letters. */
const readWords = (tokens: string[]): Word[] =>
  tokens.map((t, token) => ({ forms: forms(t), token })).filter((word) => word.forms.length > 0)

interface IndexedVerse {
  key: string
  text: string
  words: Word[]
}

let index: IndexedVerse[] | undefined

function getIndex(): IndexedVerse[] {
  index ??= VERSES.map(({ verse_key, text }) => ({ key: verse_key, text, words: readWords(text.split(' ')) }))
  return index
}

type Test = (form: string) => boolean

const exactTests = (query: string[]): Test[] => query.map((q) => (form) => form === q)

/** The two ends of a phrase can be parts of words; the middle must be exact. */
const partialTests = (query: string[]): Test[] => query.map((q, i) => (form) => {
  if (query.length === 1) return form.includes(q)
  if (i === 0) return form.endsWith(q)
  if (i === query.length - 1) return form.startsWith(q)
  return form === q
})

/** Places in the verse where all the words follow each other. */
function findPhrase(verse: IndexedVerse, tests: Test[]): Array<[first: number, last: number]> {
  const found: Array<[number, number]> = []
  for (let i = 0; i + tests.length <= verse.words.length; i++) {
    if (tests.every((test, j) => verse.words[i + j].forms.some(test))) {
      found.push([i, i + tests.length - 1])
      i += tests.length - 1
    }
  }
  return found
}

/** The text of the verse, with whole words between <mark> tags. */
function highlight(verse: IndexedVerse, places: Array<[number, number]>): string {
  const tokens = verse.text.split(' ')
  for (const [first, last] of places) {
    const start = verse.words[first].token
    tokens[start] = `<mark>${tokens[start]}`
    tokens[verse.words[last].token] += '</mark>'
  }
  return tokens.join(' ')
}

export interface SearchHit {
  verse_key: string
  /** The verse, with the words that match between <mark> tags. */
  text: string
  /** Every word matches completely. */
  strict: boolean
}

export interface SearchResult {
  /** All the verses that match, also those left out of `hits`. */
  total: number
  /** Exact matches first, then partial ones, both in the order of the Quran. */
  hits: SearchHit[]
}

/** Finds the verses that contain the query as a phrase. */
export function searchQuran(query: string, maxResults = 40): SearchResult {
  const words = queryWords(query)
  if (words.join('').length < 2) return { total: 0, hits: [] }

  const exact: SearchHit[] = []
  const partial: SearchHit[] = []
  for (const verse of getIndex()) {
    let places = findPhrase(verse, exactTests(words))
    const strict = places.length > 0
    if (!strict) places = findPhrase(verse, partialTests(words))
    if (places.length === 0) continue
    ;(strict ? exact : partial).push({ verse_key: verse.key, text: highlight(verse, places), strict })
  }
  return { total: exact.length + partial.length, hits: [...exact, ...partial].slice(0, maxResults) }
}

/** Words that say nothing about the subject of a question. */
const STOP_WORDS = new Set([
  'في من إلى على عن مع هو هي هم أن إن لا لم لن قد ما ماذا هذا هذه ذلك تلك التي الذي الذين',
  'هل كم كيف أين متى لماذا لما أي أية ثم أو أم بل لكن كل أنا أنت نحن عند بعد قبل بين',
  'حكم معنى آية آيات سورة سور القرآن قال قالوا كان يجوز',
].flatMap((line) => line.split(' ').flatMap(queryWords)))

export interface RankedHit extends SearchHit {
  /** 3 = exact phrase, 2 = partial phrase, 0–1 = share of the words found. */
  score: number
}

/**
 * Finds verses for a question. The words do not have to follow each other:
 * verses with the phrase come first, then those with the most words. A rare
 * word counts more than a common one.
 */
export function searchQuranMulti(query: string, maxResults = 30): RankedHit[] {
  const phrase = searchQuran(query, maxResults).hits
    .map((hit): RankedHit => ({ ...hit, score: hit.strict ? 3 : 2 }))
  const words = [...new Set(queryWords(query))].filter((w) => w.length > 1 && !STOP_WORDS.has(w))
  if (words.length === 0 || phrase.length >= maxResults) return phrase

  const all = getIndex()
  const tests = words.map((q): Test => {
    // A short word matches inside almost anything, so it must be exact.
    if (q.length < 3) return (form) => form === q
    // الصابرون and الصابرين are the same word in another case.
    const stem = q.length > 4 ? q.replace(/(ون|ين)$/, '') : q
    return (form) => form.includes(stem)
  })
  const matches = all
    .map((verse) => ({
      verse,
      places: tests.map((test) => verse.words.findIndex((w) => w.forms.some(test))),
    }))
    .filter(({ places }) => places.some((i) => i >= 0))
  const weights = words.map((_, w) => {
    const count = matches.filter(({ places }) => places[w] >= 0).length
    return count > 0 ? Math.log(1 + all.length / count) : 0
  })
  const totalWeight = weights.reduce((sum, w) => sum + w, 0)

  const known = new Set(phrase.map((hit) => hit.verse_key))
  const ranked = matches
    .filter(({ verse }) => !known.has(verse.key))
    .map(({ verse, places }): RankedHit => ({
      verse_key: verse.key,
      text: verse.text,
      strict: false,
      score: weights.reduce((sum, w, i) => sum + (places[i] >= 0 ? w : 0), 0) / totalWeight,
    }))
    .sort((a, b) => b.score - a.score)
  return [...phrase, ...ranked].slice(0, maxResults)
}
