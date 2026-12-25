/**
 * Browser side of the Ask tab. The server finds the verses and writes the
 * answer. When the search model is already loaded for the concept tab, the keys
 * of verses with a near meaning are sent too, as extra help.
 */

import { ASK_LIMITS } from './ask-limits'
import { findSimilarVerseKeys } from './concept-search'

export interface AskCitedVerse {
  verse_key: string
  text: string
  translation: string
}

export interface AskResult {
  answer: string
  cited_verses: AskCitedVerse[]
}

/** Shown under every answer. */
export const ASK_DISCLAIMER = 'إجابة آلية قد تخطئ، راجع أهل العلم في الأحكام'

/** Throws an error with a message for the user, in Arabic. */
export async function askQuestion(question: string): Promise<AskResult> {
  const verse_keys = await findSimilarVerseKeys(question, ASK_LIMITS.verseKeys).catch(() => [])

  let response: Response
  try {
    response = await fetch('/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, verse_keys }),
    })
  } catch {
    throw new Error('تعذّر الاتصال بالخادم. تحقق من الإنترنت ثم حاول مرة أخرى.')
  }
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.answer) throw new Error(data?.error ?? 'تعذّرت الإجابة الآن. حاول مرة أخرى.')
  return data
}
