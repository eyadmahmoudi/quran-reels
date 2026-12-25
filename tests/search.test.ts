import assert from 'node:assert/strict'
import { test } from 'node:test'
import quran from 'quran-json/dist/quran.json'
import { NextRequest } from 'next/server'
import { GET } from '../app/api/search/route'
import { searchQuran, searchQuranMulti } from '../lib/arabic-search'

const EXPECTED: Array<[query: string, verses: number]> = [
  ['الرحمن', 48],
  ['يا أيها الذين آمنوا', 89],
  ['لا إله إلا الله', 2],
  ['الصلاة', 61],
  ['موسى', 131],
  ['إبراهيم', 51],
  ['بني إسرائيل', 40],
  ['الليل', 65],
  ['مسؤولا', 4],
  ['إن مع العسر يسرا', 2],
  ['قل أعوذ برب الناس', 1],
  ['xyz', 0],
]

const texts = new Map<string, string>(quran.flatMap((s) => s.verses.map((v) => [`${s.id}:${v.id}`, v.text] as const)))
const keys = (query: string) => searchQuran(query, Infinity).hits.map((h) => h.verse_key)

test('the text has all the verses', () => assert.equal(texts.size, 6236))

for (const [query, verses] of EXPECTED) {
  test(`"${query}" is in ${verses} verses`, () => {
    const { total, hits } = searchQuran(query, Infinity)
    assert.equal(total, verses)
    assert.equal(hits.length, verses)
  })
}

test('the expected verses are found', () => {
  assert.deepEqual(keys('إن مع العسر يسرا').sort(), ['94:5', '94:6'])
  assert.deepEqual(keys('قل أعوذ برب الناس'), ['114:1'])
  assert.ok(keys('صلاة').length > 0)
})

test('diacritics, spaces and a mushaf spelling do not change the result', () => {
  assert.deepEqual(keys('ٱلرَّحْمَـٰنِ'), keys('الرحمن'))
  assert.deepEqual(keys('  لا   إله إلا الله '), keys('لا إله إلا الله'))
  assert.deepEqual(keys('ياأيها الذين آمنوا'), keys('يا أيها الذين آمنوا'))
})

test('exact words come before partial ones', () => {
  const strict = searchQuran('إبراهيم', Infinity).hits.map((h) => h.strict)
  assert.ok(strict.includes(true) && strict.includes(false))
  assert.deepEqual(strict, [...strict].sort((a, b) => Number(b) - Number(a)))
})

test('highlighting marks whole words and does not change the verse', () => {
  for (const [query] of EXPECTED) {
    for (const { verse_key, text } of searchQuran(query, Infinity).hits) {
      assert.equal(text.replace(/<\/?mark>/g, ''), texts.get(verse_key), verse_key)
      assert.match(text, /(^| )<mark>[^<]+<\/mark>( |$)/)
      assert.doesNotMatch(text, /[^ ]<mark>|<\/mark>[^ ]/)
    }
  }
  assert.equal(searchQuran('قل أعوذ برب الناس').hits[0].text, `<mark>${texts.get('114:1')}</mark>`)
})

test('the API returns 40 verses at most, and the total', async () => {
  const get = async (q: string) =>
    (await GET(new NextRequest(`http://x/api/search?q=${encodeURIComponent(q)}`))).json()
  const many = await get('يا أيها الذين آمنوا')
  assert.equal(many.results.length, 40)
  assert.equal(many.total, 89)
  assert.deepEqual(await get('xyz'), { results: [], total: 0 })
  assert.deepEqual(await get('م'), { results: [], total: 0 })
  assert.deepEqual(await get(''), { results: [], total: 0 })
})

test('questions find verses with separate words', () => {
  const find = (q: string) => searchQuranMulti(q).map((h) => h.verse_key)
  assert.ok(find('ما أجر الصابرين').includes('39:10'))
  assert.ok(find('حكم شرب الخمر').slice(0, 5).some((k) => ['2:219', '5:90', '5:91'].includes(k)))
  assert.equal(find('إن مع العسر يسرا')[0], '94:6')
  assert.deepEqual(find('xyz'), [])
  const scores = searchQuranMulti('جزاء الصابرين').map((h) => h.score)
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a))
})
