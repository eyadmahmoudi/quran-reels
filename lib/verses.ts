/** Every verse with its English translation. Server only: it is a big file. */

import meta from '@/public/embeddings/verses-meta.json'

export interface VerseText {
  verse_key: string
  text: string
  translation: string
}

/** In the order of the Quran. */
export const VERSES = meta.verses.map(({ vk, ar, tr }): VerseText => ({ verse_key: vk, text: ar, translation: tr }))

const byKey = new Map(VERSES.map((verse) => [verse.verse_key, verse]))

/** Undefined when the verse does not exist. */
export const getVerse = (key: string): VerseText | undefined => byKey.get(key)
