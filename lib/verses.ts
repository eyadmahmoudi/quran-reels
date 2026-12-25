/** Every verse with its English translation. Server only: it is a big file. */

import meta from '@/public/embeddings/verses-meta.json'

export interface VerseText {
  verse_key: string
  text: string
  translation: string
}

const byKey = new Map(
  meta.verses.map(({ vk, ar, tr }): [string, VerseText] => [vk, { verse_key: vk, text: ar, translation: tr }]),
)

/** Undefined when the verse does not exist. */
export const getVerse = (key: string): VerseText | undefined => byKey.get(key)
