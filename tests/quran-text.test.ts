import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { cleanHtml } from '../lib/clean-text'
import { buildDisplaySegments, type Clip } from '../lib/display-segments'
import type { Verse } from '../lib/quran-types'
import { drawVerseStill } from '../lib/reel-renderer'
import { splitTranslation, splitVerse } from '../lib/verse-chunking'
import { buildReelStyle } from '../lib/export-options'
import { fakeCanvas } from './fake-canvas'
import { config, verse } from './fixtures'

const verses: Array<{ vk: string; ar: string; tr: string }> =
  JSON.parse(readFileSync('public/embeddings/verses-meta.json', 'utf8')).verses
const find = (key: string) => verses.find((v) => v.vk === key)!
/** The two lengths the app uses: minimal and classic. */
const LENGTHS = [80, 90]

const endsWith = (text: string, sign: string) => text.trimEnd().endsWith(sign)

test('splitting never changes the text of a verse', () => {
  assert.equal(verses.length, 6236)
  for (const max of LENGTHS) {
    for (const v of verses) {
      assert.equal(splitVerse(v.ar, max).map((c) => c.text).join(' '), v.ar, v.vk)
    }
  }
})

test('all 22 verses split at the required stop, none of the 64 at "do not stop"', () => {
  for (const max of LENGTHS) {
    const required = verses.filter((v) => v.ar.includes('\u06D8'))
    const forbidden = verses.filter((v) => v.ar.includes('\u06D9'))
    const cutsAfter = (list: typeof verses, sign: string) =>
      list.filter((v) => splitVerse(v.ar, max).slice(0, -1).some((c) => endsWith(c.text, sign)))
    assert.equal(required.length, 22)
    assert.deepEqual(cutsAfter(required, '\u06D8').map((v) => v.vk), required.map((v) => v.vk))
    assert.equal(forbidden.length, 64)
    assert.deepEqual(cutsAfter(forbidden, '\u06D9'), [])
  }
  // Also when every word is too long for the limit.
  for (const v of verses) {
    assert.ok(splitVerse(v.ar, 1).slice(0, -1).every((c) => !endsWith(c.text, '\u06D9')), v.vk)
  }
})

test('36:76 splits after قولهم', () => {
  const words = find('36:76').ar.split(' ')
  assert.equal(words[3], '\u06D8')
  assert.deepEqual(splitVerse(words.join(' ')).map((c) => c.text), [words.slice(0, 4).join(' '), words.slice(4).join(' ')])
})

test('paired stop signs give one cut at most, and ۩ gives none', () => {
  const paired = verses.filter((v) => v.ar.includes('\u06DB'))
  assert.equal(paired.length, 6)
  for (const v of paired) {
    const cuts = splitVerse(v.ar).slice(0, -1).filter((c) => endsWith(c.text, '\u06DB'))
    assert.ok(cuts.length <= 1, v.vk)
  }
  // A cut next to ۩ can only come from the length of the text.
  for (const v of verses.filter((v) => v.ar.includes('\u06E9'))) {
    assert.ok(splitVerse(v.ar, 10_000).slice(0, -1).every((c) => !endsWith(c.text, '\u06E9')), v.vk)
  }
})

test('a part never starts with a stop sign', () => {
  for (const v of verses) {
    for (const max of [1, ...LENGTHS]) {
      assert.ok(splitVerse(v.ar, max).every((c) => !/^[\u06D6-\u06DC\u06E9]/.test(c.text)), v.vk)
    }
  }
})

test('dividing a translation loses and repeats no word', () => {
  for (const max of LENGTHS) {
    for (const v of verses) {
      const chunks = splitVerse(v.ar, max)
      const parts = splitTranslation(v.tr, chunks)
      assert.equal(parts.length, chunks.length, v.vk)
      assert.equal(parts.filter(Boolean).join(' '), v.tr, v.vk)
      if (v.tr.split(' ').length >= chunks.length) assert.ok(parts.every(Boolean), v.vk)
    }
  }
  const chunks = splitVerse(find('2:255').ar)
  assert.deepEqual(splitTranslation('un deux', chunks), ['un', 'deux', ...Array(chunks.length - 2).fill('')])
})

test('translations are cut at punctuation when it is near', () => {
  const chunks = splitVerse(find('36:76').ar)
  assert.deepEqual(splitTranslation(find('36:76').tr, chunks), [
    'So let not their speech grieve you.',
    'Indeed, We know what they conceal and what they declare.',
  ])
})

const clip = (text: Partial<Clip>): Clip => ({
  verseIndex: 0, startMs: 1000, endMs: 11_000, fileStartMs: 900, recitationMs: 10_000, pauses: [], wordTimings: [], ...text,
})

test('the video shows the chosen translation, never the word by word English', () => {
  const v = find('2:255')
  // Placeholder words: only their origin matters here.
  const chosen = Array.from({ length: 60 }, (_, i) => `mot${i}`).join(' ')
  const long = {
    ...verse,
    verse_key: '2:255',
    text_uthmani: v.ar,
    translations: [{ id: 1, resource_id: 31, text: chosen }],
    words: v.ar.split(' ').filter((t) => !/^[\u06D6-\u06DC]$/.test(t)).map((text, i) => ({
      id: i, position: i + 1, char_type_name: 'word', text_uthmani: text,
      translation: { text: 'english', language_name: 'english' },
    })),
  } as unknown as Verse
  const wordTimings = long.words!.map((_, i) => [i + 1, i * 200, i * 200 + 190])
  const ways: Array<Partial<Clip>> = [
    { wordTimings },
    { pauses: [{ startMs: 3000, endMs: 3500 }, { startMs: 6000, endMs: 6400 }] },
    {},
  ]
  for (const way of ways) {
    const segments = buildDisplaySegments([clip({ introText: 'x' }), clip(way)], [long], 'minimal')
    assert.equal(segments[0].type, 'intro')
    const parts = segments.slice(1)
    assert.ok(parts.length > 3)
    assert.equal(parts.map((s) => s.text).join(' '), v.ar)
    assert.equal(parts.map((s) => s.translation).join(' '), chosen)
    assert.equal(parts[0].startMs, 1000)
    assert.equal(parts[parts.length - 1].endMs, 11_000)
    parts.slice(1).forEach((s, i) => {
      assert.equal(s.startMs, parts[i].endMs)
      assert.ok(s.endMs > s.startMs)
    })
    assert.deepEqual(parts.map((s) => s.showMarker), parts.map((_, i) => i === parts.length - 1))
  }
})

test('cuts follow the word timings', () => {
  const v = { ...verse, verse_key: '36:76', text_uthmani: find('36:76').ar } as Verse
  // 9 words of 1 s each: the third ends the first part, with a long silence.
  const wordTimings = Array.from({ length: 9 }, (_, i) => [i + 1, i * 1000 + (i > 2 ? 1000 : 0), (i + 1) * 1000 + (i > 2 ? 1000 : 0)])
  const parts = buildDisplaySegments([clip({ wordTimings, recitationMs: 10_000 })], [v], 'minimal')
  assert.deepEqual(parts.map((s) => [s.startMs, s.endMs]), [[1000, 4000], [4000, 11_000]])
})

test('footnotes are removed with their number', () => {
  assert.equal(cleanHtml('Say, "He is Allāh, [who is] One,<sup foot_note=197829>1</sup>'), 'Say, "He is Allāh, [who is] One,')
  assert.equal(cleanHtml('a<sup foot_note="1">1</sup> b<sup foot_note="2">2</sup>.'), 'a b.')
  assert.equal(cleanHtml('<p>one</p><p>two&nbsp;&amp; <b>three</b></p>'), 'one two & three')
  assert.equal(cleanHtml(undefined), '')
  assert.deepEqual(verses.filter((v) => /\d|</.test(v.tr)).map((v) => v.vk), [])
  assert.ok(find('85:7').tr.endsWith('were witnesses.'))
})

test('HTML is cleaned in one place only', () => {
  const files = ['lib', 'components', 'hooks', 'app']
    .flatMap((dir) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((f) => `${dir}/${f}`))
    .filter((f) => /\.tsx?$/.test(f) && f !== 'lib/clean-text.ts')
  assert.deepEqual(files.filter((f) => readFileSync(f, 'utf8').includes('replace(/<[^>]+>/')), [])
})

const signature = (path: string) => readFileSync(path).subarray(0, 4).toString('latin1')
const FONT_SIGNATURES = ['\x00\x01\x00\x00', 'OTTO', 'true', 'ttcf', 'wOFF', 'wOF2']

test('every font file is a real font', () => {
  const fonts = readdirSync('public/fonts')
  assert.ok(fonts.length > 0)
  for (const font of fonts) assert.ok(FONT_SIGNATURES.includes(signature(`public/fonts/${font}`)), font)
  assert.equal(signature('node_modules/@fontsource/amiri-quran/files/amiri-quran-arabic-400-normal.woff2'), 'wOF2')
})

test('every font named in the styles exists', () => {
  const css = readFileSync('app/globals.css', 'utf8')
  const files = [...css.matchAll(/url\('\/(fonts\/[^']+)'\)/g)].map((m) => m[1])
  assert.ok(files.length > 0)
  for (const file of files) assert.ok(existsSync(`public/${file}`), file)
})

test('the tafsir has at most 4 lines, cut at a word, also without a translation', () => {
  const tafsir = Array.from({ length: 200 }, (_, i) => `كلمة${i}`).join(' ')
  const style = { ...buildReelStyle(config), showTranslation: false }
  const lines = (v: Verse) => {
    const { ctx, drawn } = fakeCanvas(1080)
    drawVerseStill(ctx, 1080, style, null, v, 0)
    return drawn.map((d) => d.text ?? '').filter((t) => t.includes('كلمة'))
  }
  const long = lines({ ...verse, tafsir })
  assert.equal(long.length, 4)
  assert.ok(long[3].endsWith('…'))
  assert.ok(tafsir.startsWith(long.join(' ').slice(0, -1)))
  assert.deepEqual(lines({ ...verse, tafsir: 'كلمة قصيرة' }), ['كلمة قصيرة'])
  assert.deepEqual(lines(verse), [])
})
