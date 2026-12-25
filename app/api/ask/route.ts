/**
 * Answers a question about the Quran.
 *
 * question → search terms (model) → search in the Quran → answer (model) → checks
 *
 * The browser sends a question and, when it has them, verse keys. It can never
 * send the text of a verse: that always comes from our own data.
 */

import { NextRequest, NextResponse } from 'next/server'
import quran from 'quran-json/dist/quran.json'
import { removeMarks, searchQuranMulti } from '@/lib/arabic-search'
import { checkAnswer } from '@/lib/ask-answer'
import { ASK_LIMITS } from '@/lib/ask-limits'
import { ANSWER_PROMPT, EXPANSION_PROMPT } from '@/lib/ask-prompts'
import { askGroq, GroqError } from '@/lib/groq'
import { createRateLimiter, getVisitorIp } from '@/lib/rate-limit'
import { getVerse } from '@/lib/verses'

export const runtime = 'nodejs'
export const maxDuration = 60

const MAX_BODY_LENGTH = 5000
const MAX_VERSES_FOR_MODEL = 24
/** Places kept free for the verses that the browser found by meaning. */
const PLACES_FOR_BROWSER = 10

const waitFor = createRateLimiter(ASK_LIMITS.questions, ASK_LIMITS.minutes * 60_000)

const MESSAGES = {
  invalid: 'تعذّر فهم الطلب. أعد كتابة السؤال ثم حاول مرة أخرى.',
  tooShort: 'اكتب سؤالك أولاً.',
  tooLong: `السؤال طويل جداً. الحد الأقصى ${ASK_LIMITS.characters} حرف.`,
  unavailable: 'خدمة الأسئلة غير متاحة الآن. حاول لاحقاً.',
  busy: 'الخدمة مشغولة الآن. حاول بعد دقيقة.',
  failed: 'تعذّرت الإجابة الآن. حاول مرة أخرى.',
  notFound: 'لم نجد آيات مناسبة لهذا السؤال. جرّب صياغة أخرى.',
}

const fail = (error: string, status: number, headers?: HeadersInit) =>
  NextResponse.json({ error }, { status, headers })

/** The question and the verse keys, or a message for the user. */
function readBody(text: string): { question: string; verseKeys: string[] } | string {
  let body: { question?: unknown; verse_keys?: unknown }
  try {
    body = JSON.parse(text)
  } catch {
    return MESSAGES.invalid
  }
  const { question, verse_keys: verseKeys = [] } = body ?? {}
  if (typeof question !== 'string') return MESSAGES.invalid
  if (question.trim().length < 2) return MESSAGES.tooShort
  if (question.trim().length > ASK_LIMITS.characters) return MESSAGES.tooLong
  if (!Array.isArray(verseKeys) || verseKeys.length > ASK_LIMITS.verseKeys) return MESSAGES.invalid
  if (!verseKeys.every((key) => typeof key === 'string' && getVerse(key))) return MESSAGES.invalid
  return { question: question.trim(), verseKeys }
}

const FACT_PATTERNS = [
  /كم عدد|كم آية|ما هي (أطول|أقصر|أول|آخر)|في أي سورة/,
  /how many|(longest|shortest|first|last) surah|(in )?which surah|who revealed/i,
]

async function getSearchTerms(question: string): Promise<string[]> {
  try {
    const raw = await askGroq({
      system: EXPANSION_PROMPT, user: question, temperature: 0.2, maxTokens: 800, json: true,
    })
    const { terms } = JSON.parse(raw) as { terms?: unknown }
    if (!Array.isArray(terms)) return []
    return terms.filter((t): t is string => typeof t === 'string' && t.length <= 100).slice(0, 12)
  } catch (error) {
    // Without a key the answer cannot work either.
    if (error instanceof GroqError && (!error.status || error.status === 429)) throw error
    console.warn('[ask] no search terms, using the question only:', error)
    return []
  }
}

/** Verse keys, best first. A verse that matches several terms comes higher. */
function findVerses(question: string, terms: string[], fromBrowser: string[]): string[] {
  const scores = new Map<string, number>()
  const add = (key: string, score: number) => scores.set(key, (scores.get(key) ?? 0) + score)
  for (const hit of searchQuranMulti(question, 100)) add(hit.verse_key, hit.score >= 2 ? 10 : hit.score)
  for (const term of terms) {
    if (term !== question) for (const hit of searchQuranMulti(term, 100)) add(hit.verse_key, hit.score)
  }
  const found = [...scores].sort((a, b) => b[1] - a[1]).map(([key]) => key)
  const places = MAX_VERSES_FOR_MODEL - Math.min(PLACES_FOR_BROWSER, fromBrowser.length)
  return [...new Set([...found.slice(0, places), ...fromBrowser, ...found.slice(places)])]
    .slice(0, MAX_VERSES_FOR_MODEL)
}

/** Without diacritics and cut when long: the model needs the meaning only. */
function describeVerse(key: string): string {
  const verse = getVerse(key)!
  const surah = quran[parseInt(key, 10) - 1]
  const short = (s: string) => (s.length > 400 ? `${s.slice(0, 400)}…` : s)
  return `[${key}] (${surah.name} / ${surah.transliteration})\n${short(removeMarks(verse.text))}\n${short(verse.translation)}`
}

export async function POST(req: NextRequest) {
  const text = await req.text()
  if (text.length > MAX_BODY_LENGTH) return fail(MESSAGES.invalid, 413)
  const body = readBody(text)
  if (typeof body === 'string') return fail(body, 400)

  const waitMs = waitFor(getVisitorIp(req.headers))
  if (waitMs > 0) {
    const minutes = Math.ceil(waitMs / 60_000)
    return fail(
      `وصلت إلى الحد: ${ASK_LIMITS.questions} أسئلة كل ${ASK_LIMITS.minutes} دقائق. الوقت المتبقي بالدقائق: ${minutes}.`,
      429,
      { 'Retry-After': String(Math.ceil(waitMs / 1000)) },
    )
  }

  const { question, verseKeys } = body
  try {
    const terms = await getSearchTerms(question)
    const verses = findVerses(question, terms, verseKeys)
    const isFact = FACT_PATTERNS.some((pattern) => pattern.test(question))
    if (verses.length === 0 && !isFact) return fail(MESSAGES.notFound, 422)

    const raw = await askGroq({
      system: ANSWER_PROMPT,
      user: [
        isFact ? 'This is a question about a fact: answer it from your knowledge (rule 1).' : '',
        `Question: ${question}`,
        `Verses, best first:\n\n${verses.map(describeVerse).join('\n\n') || '(none)'}`,
      ].filter(Boolean).join('\n\n'),
      temperature: 0.3,
      maxTokens: 2000,
    })
    const { answer, cited } = checkAnswer(raw, new Set(verses))
    if (!answer) return fail(MESSAGES.failed, 502)
    return NextResponse.json({ answer, cited_verses: cited })
  } catch (error) {
    // The details are for the logs only, never for the user.
    console.error('[ask]', error)
    if (!process.env.GROQ_API_KEY) return fail(MESSAGES.unavailable, 503)
    if (error instanceof GroqError && error.status === 429) return fail(MESSAGES.busy, 503)
    return fail(MESSAGES.failed, 502)
  }
}
