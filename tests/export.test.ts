import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { buildExportOptions, buildReelStyle } from '../lib/export-options'
import { COMPUTER_SIZE, getExportSize, PHONE_SIZE, pickRecordingType } from '../lib/export-format'
import { ExportCancelled, ExportRun } from '../lib/export-run'
import { bottomLayout, drawContent, drawFrame, drawVerseStill } from '../lib/reel-renderer'
import { fakeCanvas } from './fake-canvas'
import { config, verse } from './fixtures'

const style = buildReelStyle(config)
const still = { animTimeMs: 0, progress: 0.5 }

test('the export gets every setting that changes the picture', () => {
  const options = buildExportOptions(config, [verse])
  assert.deepEqual(options, {
    verses: [verse],
    style: {
      background: config.background,
      surahName: 'الإخلاص',
      displayMode: 'classic',
      showTranslation: true,
      calligraphyStyle: 'reem-kufi',
      showHijriDate: true,
      showTafsir: true,
      showJuzProgress: true,
      watermark: 'name',
    },
    qdcRecitationId: 7,
    reciterFolder: 'Alafasy_128kbps',
    surahId: 112,
    startVerse: 1,
    endVerse: 2,
    includeIstiadha: true,
  })
  assert.equal(buildExportOptions(config, []), null)
  assert.equal(buildExportOptions({ ...config, surah: null }, [verse]), null)
})

test('exports start in one place only', () => {
  const files = readdirSync('components', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'))
  const callers = files.filter((f) => /generateVideo\(/.test(readFileSync(`components/${f}`, 'utf8')))
  assert.deepEqual(callers.map((f) => f.replace(/\\/g, '/')), ['studio/generator-context.tsx'])
})

test('preview and export draw the same frame at every size', () => {
  const [preview, computer, phone] = [540, 1080, 720].map((width) => {
    const { ctx, drawn } = fakeCanvas(width)
    if (width === 540) drawVerseStill(ctx, width, style, null, verse, 0)
    else drawFrame(ctx, width, style, null, { type: 'verse', verse, showMarker: true }, { animTimeMs: 0, progress: 0 })
    return drawn.map((d) => ({ ...d, x: Math.round(d.x * 100), y: Math.round(d.y * 100), w: Math.round((d.w ?? 0) * 100), h: Math.round((d.h ?? 0) * 100) }))
  })
  assert.deepEqual(computer, preview)
  assert.deepEqual(phone, preview)
  assert.ok(preview.some((d) => d.text === '@name'))
  assert.ok(preview.some((d) => d.text?.startsWith('Juz 30')))
  assert.ok(preview.some((d) => d.text === verse.text_uthmani && d.font.includes('Reem Kufi')))
})

test('the watermark reads @name, also during the intro', () => {
  for (const content of [{ type: 'intro', text: 'أعوذ بالله' }, { type: 'verse', verse, showMarker: true }] as const) {
    for (const watermark of ['name', '@name', ' name ']) {
      const { ctx, drawn } = fakeCanvas()
      drawFrame(ctx, 1080, { ...style, watermark }, null, content, still)
      const mark = drawn.filter((d) => d.text?.includes('name'))
      assert.equal(mark.length, 1)
      assert.equal(mark[0].text, '@name')
      assert.equal(mark[0].direction, 'ltr')
    }
  }
  const { ctx, drawn } = fakeCanvas()
  drawFrame(ctx, 1080, { ...style, watermark: '  ' }, null, undefined, still)
  assert.ok(!drawn.some((d) => d.text?.includes('@')))
})

test('watermark, Juz bar and progress bar never overlap', () => {
  for (const mode of ['minimal', 'classic'] as const) {
    const on = bottomLayout(mode, true)
    const off = bottomLayout(mode, false)
    // 22 px text: about 18 px above the baseline and 7 px below it.
    assert.ok(on.juzBarTop + 8 < on.watermarkBaseline - 18)
    if (mode === 'classic') {
      assert.ok(on.watermarkBaseline + 7 < on.progressBarTop)
      assert.ok(off.juzBarTop + 8 < off.progressBarTop)
    }
    assert.ok(on.watermarkBaseline + 7 < 1920)
  }
})

test('Nabi words are a quarter em apart, other fonts keep their own space', () => {
  const words = 'قل هو الله'
  const draw = (calligraphyStyle: string) => {
    const { ctx, drawn } = fakeCanvas()
    drawContent(ctx, 1080, { ...style, displayMode: 'minimal', calligraphyStyle }, { type: 'intro', text: words }, 1)
    return drawn.filter((d) => d.kind === 'text')
  }
  assert.deepEqual(draw('amiri').map((d) => d.text), [words])
  const nabi = draw('nabi')
  assert.deepEqual(nabi.map((d) => d.text), ['قل', 'هو', 'الله'])
  // Two letters of half an em (52 px) and then a gap of a quarter em.
  assert.equal(nabi[0].x - nabi[1].x, 52 + 52 * 0.25)
  // The line stays centred.
  assert.ok(Math.abs((nabi[0].x + (nabi[2].x - 104)) / 2 - 540) < 0.01)
})

test('a line never starts with a detached stop sign', () => {
  const long = { ...verse, text_uthmani: Array(30).fill('كلمة ۚ').join(' ') }
  const { ctx, drawn } = fakeCanvas()
  drawFrame(ctx, 1080, { ...style, calligraphyStyle: 'amiri' }, null, { type: 'verse', verse: long, showMarker: true }, still)
  const lines = drawn.filter((d) => d.text?.includes('كلمة'))
  assert.ok(lines.length > 1)
  for (const line of lines) assert.match(line.text!, /^كلمة .*ۚ$/)
})

test('computers export 1080 × 1920, phones and tablets 720 × 1280', () => {
  const size = (userAgent: string, maxTouchPoints = 0) => getExportSize({ userAgent, maxTouchPoints })
  assert.equal(size('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0', 10), COMPUTER_SIZE)
  assert.equal(size('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15'), COMPUTER_SIZE)
  assert.equal(size('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 5), PHONE_SIZE)
  assert.equal(size('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Mobile/15E148', 5), PHONE_SIZE)
  assert.equal(size('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36', 5), PHONE_SIZE)
})

test('a browser that only records MP4 still gets a video', () => {
  assert.equal(pickRecordingType((t) => t === 'video/mp4'), 'video/mp4')
  assert.equal(pickRecordingType((t) => t.startsWith('video/webm')), 'video/webm;codecs=vp8,opus')
  assert.equal(pickRecordingType(() => false), null)
  assert.equal(pickRecordingType(undefined), null)
})

test('cancelling a run releases everything and never affects the next run', async () => {
  const released: string[] = []
  const first = new ExportRun()
  first.onDispose(() => released.push('audio'))
  first.onDispose(() => { throw new Error('already stopped') })
  first.onDispose(() => released.push('worker'))
  const waiting = first.wait(new Promise(() => {}))
  first.cancel()
  await assert.rejects(waiting, ExportCancelled)
  assert.deepEqual(released, ['worker', 'audio'])

  const second = new ExportRun()
  assert.equal(first.cancelled, true)
  assert.equal(second.cancelled, false)
  assert.equal(await second.wait(Promise.resolve(7)), 7)
  first.cancel()
  assert.equal(released.length, 2)
  // Something created too late is released at once.
  first.onDispose(() => released.push('late'))
  assert.equal(released.at(-1), 'late')
  await assert.rejects(first.wait(Promise.reject(new Error('late failure'))), ExportCancelled)
})
