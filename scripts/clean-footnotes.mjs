/**
 * One-time repair of public/embeddings/verses-meta.json.
 *
 * The translations were saved with their footnote numbers ("One,1"). This
 * removes them. verses.bin is not touched. Running it again changes nothing.
 *
 *   node scripts/clean-footnotes.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'

const file = new URL('../public/embeddings/verses-meta.json', import.meta.url)
const meta = JSON.parse(readFileSync(file, 'utf8'))

let changed = 0
for (const verse of meta.verses) {
  // A number stuck to a letter or a punctuation mark is a footnote.
  let text = verse.tr.replace(/(?<=[\p{L}\p{P}])\d+/gu, '')
  // 85:7 is the only verse where the number stands alone, at the end.
  if (verse.vk === '85:7') text = text.replace(/ 1$/, '')
  if (text !== verse.tr) changed++
  verse.tr = text
}

const left = meta.verses.filter((v) => /\d/.test(v.tr)).map((v) => v.vk)
writeFileSync(file, JSON.stringify(meta))
console.log(`Cleaned ${changed} of ${meta.verses.length} translations. Still with digits: ${left.join(', ') || 'none'}`)
