import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NextRequest } from 'next/server'
import { GET } from '../app/api/search/route'
import { searchQuran, searchQuranMulti } from '../lib/arabic-search'
import { SURAHS } from '../lib/surahs'
import { getVerse, VERSES } from '../lib/verses'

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

const keys = (query: string) => searchQuran(query, Infinity).hits.map((h) => h.verse_key)

test('there are 6,236 verses, in 114 surahs with a name', () => {
  assert.equal(VERSES.length, 6236)
  assert.deepEqual([...new Set(VERSES.map((v) => parseInt(v.verse_key)))], SURAHS.map((_, i) => i + 1))
  assert.equal(SURAHS.length, 114)
  assert.deepEqual(SURAHS[111], ['الإخلاص', 'Al-Ikhlas'])
  assert.equal(new Set(SURAHS.map(([name]) => name)).size, 114)
})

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
      assert.equal(text.replace(/<\/?mark>/g, ''), getVerse(verse_key)?.text, verse_key)
      assert.match(text, /(^| )<mark>[^<]+<\/mark>( |$)/)
      assert.doesNotMatch(text, /[^ ]<mark>|<\/mark>[^ ]/)
    }
  }
  assert.equal(searchQuran('قل أعوذ برب الناس').hits[0].text, `<mark>${getVerse('114:1')?.text}</mark>`)
})

test('the right words are highlighted', () => {
  const marked = (query: string, key: string) =>
    searchQuran(query, Infinity).hits.find((h) => h.verse_key === key)?.text.match(/<mark>(.*?)<\/mark>/)?.[1]
  const words = (key: string, from: number, to: number) => getVerse(key)!.text.split(' ').slice(from, to).join(' ')
  assert.equal(marked('لا أعبد الذي فطرني', '36:22'), words('36:22', 2, 6))
  assert.equal(marked('وما لي', '36:22'), words('36:22', 0, 2))
  assert.equal(marked('والله مخرج', '2:72'), words('2:72', 6, 8))
  assert.equal(marked('ما لي لا أرى الهدهد', '27:20'), words('27:20', 3, 8))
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
