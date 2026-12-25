import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { algeriaTime } from '../lib/algeria-time'
import { formatTime, getNextPrayer, prayerMinutes } from '../lib/prayer-times'
import { DEFAULT_WILAYA, WILAYAS } from '../lib/wilayas'

const place = (wilaya: number) => {
  const [, , latitude, longitude] = WILAYAS.find(([number]) => number === wilaya)!
  return [latitude, longitude] as const
}

const OFFICIAL: Array<[wilaya: number, date: string, times: string]> = [
  [16, '2026-12-25', '06:26 07:59 12:48 15:20 17:41 19:05'],
  [16, '2026-06-21', '03:38 05:30 12:50 16:42 20:13 21:55'],
  [16, '2026-09-18', '05:05 06:33 12:42 16:12 18:55 20:13'],
  [16, '2027-02-08', '06:17 07:44 13:02 15:58 18:24 19:44'],
  [16, '2027-04-16', '04:42 06:13 12:48 16:29 19:26 20:50'],
  [17, '2026-12-25', '06:22 07:53 12:48 15:25 17:46 19:08'],
  [1, '2026-12-25', '06:27 07:50 13:02 15:54 18:16 19:32'],
]

for (const [wilaya, date, times] of OFFICIAL) {
  test(`wilaya ${wilaya} on ${date} is within 1 minute of the official times`, () => {
    const [year, month, day] = date.split('-').map(Number)
    const { Fajr, Sunrise, Dhuhr, Asr, Maghrib, Isha } = prayerMinutes(year, month, day, ...place(wilaya))
    const ours = [Fajr, Sunrise, Dhuhr, Asr, Maghrib, Isha]
    times.split(' ').forEach((time, i) => {
      const [hours, minutes] = time.split(':').map(Number)
      assert.ok(Math.abs(ours[i] - (hours * 60 + minutes)) <= 1, `${formatTime(ours[i])} instead of ${time}`)
    })
  })
}

test('there are 58 wilayas, and every one has times in the right order all year', () => {
  assert.deepEqual(WILAYAS.map(([number]) => number), Array.from({ length: 58 }, (_, i) => i + 1))
  assert.equal(WILAYAS.find(([number]) => number === DEFAULT_WILAYA)?.[1], 'الجزائر')
  for (const [number, , latitude, longitude] of WILAYAS) {
    for (let day = 1; day <= 365; day++) {
      const times = Object.values(prayerMinutes(2027, 1, day, latitude, longitude))
      assert.ok(times.every((t, i) => t > (times[i - 1] ?? 0) && t < 24 * 60), `wilaya ${number}, day ${day}: ${times}`)
    }
  }
})

const deviceZone = process.env.TZ
afterEach(() => {
  if (deviceZone === undefined) delete process.env.TZ
  else process.env.TZ = deviceZone
})

test('the time is the one in Algiers', () => {
  const clock = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Algiers', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23',
  })
  for (let hour = 0; hour < 366 * 24; hour += 5) {
    const date = new Date(Date.UTC(2026, 11, 1, hour, 37))
    const { year, month, day, minutes } = algeriaTime(date)
    const two = (n: number) => String(n).padStart(2, '0')
    assert.equal(`${year}-${two(month)}-${two(day)}, ${formatTime(minutes)}`, clock.format(date))
  }
})

for (const zone of ['Africa/Algiers', 'Europe/Paris', 'America/New_York']) {
  const next = (time: string) => {
    process.env.TZ = zone
    return getNextPrayer(new Date(time), ...place(16))
  }

  test(`the countdown is right on a device in ${zone}`, () => {
    // 24 and 25 December 2026, times in Algeria
    const afternoon = next('2026-12-25T16:00:00+01:00')
    assert.deepEqual([afternoon.name, afternoon.minutesLeft], ['Maghrib', afternoon.time - 16 * 60])

    // 23:30: the Fajr of tomorrow, with the time of tomorrow
    const lateEvening = next('2026-12-24T23:30:00+01:00')
    const fajr = prayerMinutes(2026, 12, 25, ...place(16)).Fajr
    assert.deepEqual(lateEvening, { name: 'Fajr', time: fajr, minutesLeft: 30 + fajr, isTomorrow: true })

    // 00:10: the same prayer, 40 minutes later, now today
    const afterMidnight = next('2026-12-25T00:10:00+01:00')
    assert.deepEqual(afterMidnight, { name: 'Fajr', time: fajr, minutesLeft: fajr - 10, isTomorrow: false })
  })
}

test('after Isha the Fajr is calculated for tomorrow, also at the end of a month and a year', () => {
  for (const [evening, tomorrow] of [
    ['2027-04-30T23:30:00+01:00', [2027, 5, 1]],
    ['2026-12-31T23:30:00+01:00', [2027, 1, 1]],
    ['2027-04-16T23:30:00+01:00', [2027, 4, 17]],
  ] as Array<[string, [number, number, number]]>) {
    assert.equal(getNextPrayer(new Date(evening), ...place(16)).time, prayerMinutes(...tomorrow, ...place(16)).Fajr)
  }
  // In April the Fajr is earlier every day.
  assert.ok(prayerMinutes(2027, 4, 17, ...place(16)).Fajr < prayerMinutes(2027, 4, 16, ...place(16)).Fajr)
})

test('the next prayer is never sunrise, and changes at the minute of the prayer', () => {
  const { Fajr, Dhuhr } = prayerMinutes(2026, 12, 25, ...place(16))
  const at = (minutes: number) =>
    getNextPrayer(new Date(Date.parse('2026-12-25T00:00:00+01:00') + minutes * 60_000), ...place(16))
  assert.deepEqual([at(Fajr - 1).name, at(Fajr - 1).minutesLeft], ['Fajr', 1])
  assert.deepEqual([at(Fajr).name, at(Fajr).minutesLeft], ['Dhuhr', Dhuhr - Fajr])
})
