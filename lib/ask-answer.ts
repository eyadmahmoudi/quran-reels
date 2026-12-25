/** Checks the answer of the model before a user sees it. Server only. */

import { getVerse, type VerseText } from './verses'

/** Verse numbers between brackets: [2:255], [٢:٢٥٥], 【2:255】, [2:255, 3:18]. */
const CITATION = /[[【]([\d٠-٩]{1,3}\s*[:：]\s*[\d٠-٩]{1,3}[\d٠-٩\s:：,،;؛–-]*)[\]】]/g

const toLatinDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))

/** Text between quotation marks that is long enough to be a verse. */
const QUOTE = /﴿[^﴾]*﴾?|«[^»]*»|“[^”]*”|"[^"\n]*"/g
const MAX_QUOTED_WORDS = 3

/**
 * - Removes citations of verses the model did not get.
 * - Removes long quotes: the text of a verse is only shown from our own data,
 *   in the cards under the answer. A model can write a verse with a mistake.
 * - Removes Markdown signs, because the answer is shown as plain text.
 */
export function checkAnswer(raw: string, allowed: Set<string>): { answer: string; cited: VerseText[] } {
  const cited = new Map<string, VerseText>()

  const answer = raw
    .replace(QUOTE, (quote) => {
      const isVerse = quote.startsWith('﴿') || quote.split(/\s+/).length > MAX_QUOTED_WORDS
      return isVerse ? '' : quote
    })
    .replace(CITATION, (_, list: string) =>
      [...toLatinDigits(list).matchAll(/(\d+)\s*[:：]\s*(\d+)/g)]
        .map((m) => `${+m[1]}:${+m[2]}`)
        .filter((key) => {
          const verse = allowed.has(key) ? getVerse(key) : undefined
          if (verse) cited.set(key, verse)
          return !!verse
        })
        .map((key) => `[${key}]`)
        .join(' '))
    .replace(/\*\*|__|^#+\s+/gm, '')
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ +([.,،؛:!?؟)])/g, '$1')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return { answer, cited: [...cited.values()] }
}
