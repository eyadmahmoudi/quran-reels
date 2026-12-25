import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { getHijriDate } from '../lib/hijri-date'

/** Noon in Algeria on that day. */
const hijri = (day: string) => getHijriDate(new Date(`${day}T12:00:00+01:00`)).formattedEn

for (const [day, expected] of [
  ['2026-06-16', '1 Muharram 1448 AH'],
  ['2026-12-25', '15 Rajab 1448 AH'],
  ['2027-01-08', '29 Rajab 1448 AH'],
  ['2027-01-09', "1 Sha'ban 1448 AH"],
  ['2027-02-08', '1 Ramadan 1448 AH'],
  ['2027-06-05', '29 Dhu al-Hijjah 1448 AH'],
]) {
  test(`${day} is ${expected}`, () => assert.equal(hijri(day), expected))
}

test('the date in Arabic', () => {
  assert.equal(getHijriDate(new Date('2027-01-09T12:00:00+01:00')).formattedAr, '١ شعبان ١٤٤٨')
})

test('in 1448 every day follows the one before, and months have 29 or 30 days', () => {
  const start = Date.parse('2026-06-16T12:00:00+01:00')
  let previous = getHijriDate(new Date(start))
  for (let i = 1; i < 355; i++) {
    const today = getHijriDate(new Date(start + i * 86_400_000))
    if (today.day === 1) {
      assert.equal(today.month, previous.month + 1)
      assert.ok(previous.day === 29 || previous.day === 30, `${previous.formattedEn} is the last day`)
    } else {
      assert.deepEqual([today.month, today.day], [previous.month, previous.day + 1])
    }
    previous = today
  }
  assert.equal(previous.formattedEn, '29 Dhu al-Hijjah 1448 AH')
})

test('the formula is used outside the list', () => {
  assert.match(hijri('2026-06-10'), /Dhu al-Hijjah 1447 AH$/)
  assert.match(hijri('2027-06-20'), /Muharram 1449 AH$/)
})

const deviceZone = process.env.TZ
afterEach(() => {
  if (deviceZone === undefined) delete process.env.TZ
  else process.env.TZ = deviceZone
})

test('the date changes at midnight in Algeria, on any device', () => {
  for (const zone of ['Africa/Algiers', 'Europe/Paris', 'America/New_York', 'Asia/Tokyo']) {
    process.env.TZ = zone
    assert.equal(getHijriDate(new Date('2027-01-08T23:59:59+01:00')).formattedEn, '29 Rajab 1448 AH', zone)
    assert.equal(getHijriDate(new Date('2027-01-09T00:00:00+01:00')).formattedEn, "1 Sha'ban 1448 AH", zone)
  }
})
