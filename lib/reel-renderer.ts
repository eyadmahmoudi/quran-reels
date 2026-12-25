/**
 * The one place that draws a reel frame.
 *
 * The preview, the recorded video and the image fallback all call this module,
 * so they cannot differ. Everything is laid out on a virtual 1080 × 1920 page
 * and scaled to the real canvas, so line breaks are the same at every size.
 */

import { drawAnimatedBackground } from './animations'
import { cleanHtml } from './clean-text'
import { getHijriDate } from './hijri-date'
import { CALLIGRAPHY_STYLES, type BackgroundOption, type Verse } from './quran-types'

export const PAGE_WIDTH = 1080
export const PAGE_HEIGHT = 1920

/** Animated backgrounds use fixed pixel sizes designed for a 540 × 960 canvas. */
const ANIMATION_WIDTH = 540

/** For the verse marker and the surah name, whatever the chosen calligraphy is. */
const MARKER_FONTS = '"Amiri Quran", "Scheherazade New", serif'

const MAX_TAFSIR_LINES = 4

export interface ReelStyle {
  background: BackgroundOption
  surahName: string
  displayMode: 'minimal' | 'classic'
  showTranslation: boolean
  calligraphyStyle: string
  showHijriDate: boolean
  showTafsir: boolean
  showJuzProgress: boolean
  watermark: string
}

export type ReelContent =
  | { type: 'intro'; text: string }
  | {
      type: 'verse'
      verse: Verse
      /** Part of the verse to show. Left out = the whole verse. */
      text?: string
      /** Part of the translation to show. Left out = the whole translation. */
      translation?: string
      showMarker: boolean
    }

export interface FrameState {
  animTimeMs: number
  /** 0–1, drives the bar of the classic layout. */
  progress: number
  opacity?: number
}

type Ctx = CanvasRenderingContext2D

function toArabicNumerals(n: number): string {
  return n.toString().replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d])
}

// ── Loading ───────────────────────────────────────────────────────────────

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    if (!src.startsWith('blob:') && !src.startsWith('data:')) img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = src
  })
}

/** Loads the picture behind the text, or null for gradients and animations. */
export async function loadBackgroundImage(background: BackgroundOption): Promise<HTMLImageElement | null> {
  if (!['custom', 'preset', 'image'].includes(background.type)) return null
  const url = typeof background.value === 'string' ? background.value : background.value[0]
  if (!url) return null
  try {
    return await loadImage(url)
  } catch {
    return null
  }
}

/**
 * Loads every font a frame can use. The sample text matters: the web fonts are
 * split by alphabet, and the browser only fetches the parts the text needs.
 */
export async function loadReelFonts(calligraphyStyle: string): Promise<void> {
  const arabic = 'بِسْمِ ٱللَّهِ ۝١٢٣'
  const latin = 'Juz 1 @a'
  const requests: Array<[string, string]> = [
    [`58px ${getCalligraphyFont(calligraphyStyle).family}`, arabic],
    ['58px "Amiri Quran"', arabic],
    ['58px "Scheherazade New"', arabic],
    ['500 18px "Reem Kufi"', arabic],
    ['400 12px Inter', latin],
    ['500 22px Inter', latin],
  ]
  await Promise.all(requests.map(([font, text]) => document.fonts.load(font, text).catch(() => [])))
}

// ── Text helpers ──────────────────────────────────────────────────────────

function getCalligraphyFont(styleId: string): { family: string; wideSpaces: boolean } {
  const style = CALLIGRAPHY_STYLES.find((s) => s.id === styleId) ?? CALLIGRAPHY_STYLES[0]
  // The space of the Nabi font is almost zero wide, so its words touch.
  return { family: style.fontFamily, wideSpaces: style.id === 'nabi' }
}

/** Splits on spaces, keeping a detached stop sign with the word before it. */
function toWords(text: string): string[] {
  const words: string[] = []
  for (const token of text.split(/\s+/).filter(Boolean)) {
    if (words.length > 0 && /^[\u06D6-\u06DC\u06E9]+$/.test(token)) words[words.length - 1] += ` ${token}`
    else words.push(token)
  }
  return words
}

interface ArabicFont {
  size: number
  family: string
  wideSpaces: boolean
}

const wordGap = (ctx: Ctx, font: ArabicFont) =>
  font.wideSpaces ? font.size * 0.25 : ctx.measureText(' ').width

function measureArabic(ctx: Ctx, words: string[], font: ArabicFont): number {
  if (!font.wideSpaces) return ctx.measureText(words.join(' ')).width
  const letters = words.reduce((sum, word) => sum + ctx.measureText(word).width, 0)
  return letters + wordGap(ctx, font) * Math.max(0, words.length - 1)
}

/** Draws one right-to-left line that ends at `right`. */
function drawArabic(ctx: Ctx, words: string[], font: ArabicFont, right: number, y: number) {
  ctx.textAlign = 'right'
  if (!font.wideSpaces) {
    ctx.fillText(words.join(' '), right, y)
    return
  }
  let x = right
  for (const word of words) {
    ctx.fillText(word, x, y)
    x -= ctx.measureText(word).width + wordGap(ctx, font)
  }
}

function wrap(words: string[], maxWidth: number, measure: (words: string[]) => number): string[][] {
  const lines: string[][] = []
  let line: string[] = []
  for (const word of words) {
    if (line.length > 0 && measure([...line, word]) > maxWidth) {
      lines.push(line)
      line = [word]
    } else {
      line.push(word)
    }
  }
  if (line.length > 0) lines.push(line)
  return lines
}

/** Long texts can be limited: the last line is then cut at a word, with "…". */
function wrapText(ctx: Ctx, text: string, maxWidth: number, maxLines = Infinity): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const measure = (line: string[]) => ctx.measureText(line.join(' ')).width
  const lines = wrap(words, maxWidth, measure)
  if (lines.length > maxLines) {
    const last = lines[maxLines - 1]
    const withDots = () => [...last.slice(0, -1), `${last[last.length - 1].replace(/[،؛,.:;]+$/, '')}…`]
    while (last.length > 1 && measure(withDots()) > maxWidth) last.pop()
    lines.splice(maxLines - 1, Infinity, withDots())
  }
  return lines.map((line) => line.join(' '))
}

const hasArabic = (text: string) => /[\u0600-\u06FF]/.test(text)

// ── Bottom area ───────────────────────────────────────────────────────────

/**
 * Where the bottom items go, so they never touch: the classic progress bar at
 * the bottom, the watermark above it, the Juz bar above the watermark.
 */
export function bottomLayout(displayMode: 'minimal' | 'classic', hasWatermark: boolean) {
  const classic = displayMode === 'classic'
  const watermarkBaseline = PAGE_HEIGHT - (classic ? 44 : 36)
  const juzBarTop = hasWatermark ? watermarkBaseline - 42 : PAGE_HEIGHT - 44
  return {
    progressBarTop: PAGE_HEIGHT - 30,
    watermarkBaseline,
    juzBarTop,
    juzLabelBaseline: juzBarTop - 6,
  }
}

function drawProgressBar(ctx: Ctx, progress: number, contentBottom: number | undefined) {
  const height = 6
  let top = PAGE_HEIGHT - 30
  if (contentBottom !== undefined && contentBottom + 18 > top) {
    top = Math.min(contentBottom + 18, PAGE_HEIGHT - height - 10)
  }
  ctx.fillStyle = 'rgba(255,255,255,0.2)'
  ctx.fillRect(40, top, PAGE_WIDTH - 80, height)
  ctx.fillStyle = 'rgba(212,175,55,0.9)'
  ctx.fillRect(40, top, (PAGE_WIDTH - 80) * progress, height)
}

function drawWatermark(ctx: Ctx, blur: (n: number) => void, style: ReelStyle) {
  const name = style.watermark.trim()
  if (!name) return
  ctx.save()
  ctx.font = '500 22px Inter, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  // The canvas inherits the page's right-to-left direction, which would show
  // the handle as "name@".
  ctx.direction = 'ltr'
  ctx.shadowColor = 'rgba(0,0,0,0.7)'
  blur(10)
  ctx.fillStyle = 'rgba(255,255,255,0.72)'
  ctx.fillText(
    name.startsWith('@') ? name : `@${name}`,
    PAGE_WIDTH / 2,
    bottomLayout(style.displayMode, true).watermarkBaseline,
  )
  ctx.restore()
}

function drawJuzBar(ctx: Ctx, blur: (n: number) => void, style: ReelStyle, verse: Verse) {
  const juz = verse.juz_number ?? 0
  const hizb = verse.hizb_number ?? 0
  const { juzBarTop: top, juzLabelBaseline } = bottomLayout(style.displayMode, !!style.watermark.trim())
  const left = 60
  const width = PAGE_WIDTH - 120
  const height = 4

  ctx.save()
  ctx.font = '500 14px Inter, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.direction = 'ltr'
  ctx.shadowColor = 'rgba(0,0,0,0.7)'
  blur(6)
  ctx.fillStyle = 'rgba(255,255,255,0.55)'
  ctx.fillText(
    hizb > 0 ? `Juz ${juz} of 30  ·  Hizb ${hizb} of 60` : `Juz ${juz} of 30`,
    PAGE_WIDTH / 2,
    juzLabelBaseline,
  )

  ctx.fillStyle = 'rgba(255,255,255,0.12)'
  ctx.fillRect(left, top, width, height)
  ctx.fillStyle = 'rgba(212,175,55,0.5)'
  ctx.fillRect(left, top, width * (juz / 30), height)
  if (hizb > 0) {
    ctx.fillStyle = 'rgba(212,175,55,0.25)'
    // Even Hizb positions are Juz limits, so only the odd ones get a mark.
    for (let i = 1; i <= 60; i += 2) ctx.fillRect(left + width * (i / 60), top - 1, 2, height + 2)
    ctx.fillStyle = 'rgba(212,175,55,0.85)'
    ctx.beginPath()
    ctx.arc(left + width * (hizb / 60), top + height / 2, 4, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

// ── Background and header ─────────────────────────────────────────────────

const GRADIENTS: Array<[string, string, string]> = [
  ['emerald', '#0a1a14', '#0d2818'],
  ['royal', '#0a0f1a', '#1a2a4a'],
  ['blue', '#0a0f1a', '#1a2a4a'],
  ['golden', '#1a1510', '#2a2015'],
  ['purple', '#0f0a1a', '#1e1040'],
]

function drawBackground(ctx: Ctx, style: ReelStyle, image: HTMLImageElement | null, animTimeMs: number) {
  const { background, displayMode } = style
  const value = typeof background.value === 'string' ? background.value : (background.value[0] ?? '')

  if (background.type === 'animated') {
    const scale = PAGE_WIDTH / ANIMATION_WIDTH
    ctx.save()
    ctx.scale(scale, scale)
    drawAnimatedBackground(ctx, ANIMATION_WIDTH, PAGE_HEIGHT / scale, animTimeMs, value)
    ctx.restore()
  } else if (image && image.width > 0 && image.height > 0) {
    const scale = Math.max(PAGE_WIDTH / image.width, PAGE_HEIGHT / image.height)
    const w = image.width * scale
    const h = image.height * scale
    ctx.drawImage(image, (PAGE_WIDTH - w) / 2, (PAGE_HEIGHT - h) / 2, w, h)
  } else {
    const [, edge, middle] = GRADIENTS.find(([name]) => value.includes(name)) ?? ['', '#0c1220', '#1a2744']
    const gradient = ctx.createLinearGradient(0, 0, 0, PAGE_HEIGHT)
    gradient.addColorStop(0, edge)
    gradient.addColorStop(0.5, middle)
    gradient.addColorStop(1, edge)
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT)
  }

  // Dark layer that keeps the text readable.
  const rich = background.type === 'animated' || !!image
  const darkness = displayMode === 'minimal' ? (rich ? 0.3 : 0.2) : (rich ? 0.55 : 0.25)
  ctx.fillStyle = `rgba(0,0,0,${darkness})`
  ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT)
}

function drawHijriDate(ctx: Ctx, blur: (n: number) => void, displayMode: 'minimal' | 'classic') {
  const hijri = getHijriDate()
  const y = displayMode === 'classic' ? 52 : 36
  ctx.save()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.shadowColor = 'rgba(0,0,0,0.8)'
  ctx.font = '500 18px "Reem Kufi", "Noto Naskh Arabic", sans-serif'
  ctx.direction = 'rtl'
  blur(8)
  ctx.fillStyle = 'rgba(212,175,55,0.85)'
  ctx.fillText(hijri.formattedAr, PAGE_WIDTH / 2, y)
  ctx.font = '400 12px Inter, system-ui, sans-serif'
  ctx.direction = 'ltr'
  blur(4)
  ctx.fillStyle = 'rgba(255,255,255,0.4)'
  ctx.fillText(hijri.formattedEn, PAGE_WIDTH / 2, y + 18 * 0.8)
  ctx.restore()
}

function drawSurahName(ctx: Ctx, surahName: string) {
  ctx.save()
  ctx.fillStyle = 'rgba(0,0,0,0.45)'
  const [x, y, w, h, r] = [PAGE_WIDTH / 2 - 160, 90, 320, 56, 28]
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = 'rgba(212,175,55,0.9)'
  ctx.font = `30px ${MARKER_FONTS}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.direction = 'rtl'
  ctx.fillText(surahName, PAGE_WIDTH / 2, 118)
  ctx.restore()
}

// ── Content ───────────────────────────────────────────────────────────────

function drawIntro(ctx: Ctx, blur: (n: number) => void, style: ReelStyle, text: string) {
  const font = { size: 52, ...getCalligraphyFont(style.calligraphyStyle) }
  ctx.fillStyle = 'white'
  ctx.font = `${font.size}px ${font.family}`
  ctx.textBaseline = 'middle'
  ctx.direction = 'rtl'
  ctx.shadowColor = 'rgba(0,0,0,0.9)'
  blur(18)
  const words = toWords(text)
  drawArabic(ctx, words, font, PAGE_WIDTH / 2 + measureArabic(ctx, words, font) / 2, PAGE_HEIGHT * 0.44)
}

/** Returns the bottom of the translation in the classic layout, for its bar. */
function drawVerse(
  ctx: Ctx,
  blur: (n: number) => void,
  style: ReelStyle,
  content: Extract<ReelContent, { type: 'verse' }>,
): number | undefined {
  const { verse, showMarker } = content
  const minimal = style.displayMode === 'minimal'
  const font: ArabicFont = { size: minimal ? 58 : 68, ...getCalligraphyFont(style.calligraphyStyle) }
  const bodyFont = `${font.size}px ${font.family}`
  const markerFont = `${font.size}px ${MARKER_FONTS}`

  ctx.fillStyle = 'white'
  ctx.textBaseline = 'middle'
  ctx.direction = 'rtl'
  ctx.shadowColor = 'rgba(0,0,0,0.9)'
  blur(minimal ? 18 : 24)

  const text = content.text ?? (verse.text_uthmani || verse.words?.map((w) => w.text_uthmani).join(' ') || '')
  const marker = `۝${toArabicNumerals(parseInt(verse.verse_key.split(':')[1] || '1', 10))}`

  ctx.font = markerFont
  const markerWidth = ctx.measureText(marker).width
  ctx.font = bodyFont
  const gap = wordGap(ctx, font)
  const maxWidth = PAGE_WIDTH - 100
  const lines = wrap(toWords(text), maxWidth, (words) => measureArabic(ctx, words, font))
  const lastLine = lines[lines.length - 1]
  // The marker gets its own line when it does not fit after the last word.
  if (showMarker && lastLine && measureArabic(ctx, lastLine, font) + gap + markerWidth > maxWidth) lines.push([])

  const lineHeight = font.size * 2
  const textHeight = lines.length * lineHeight
  const centerY = minimal ? PAGE_HEIGHT * 0.44 : PAGE_HEIGHT / 2 - (style.showTranslation ? 80 : 0)
  const top = centerY - textHeight / 2

  lines.forEach((words, i) => {
    const y = top + i * lineHeight
    const withMarker = showMarker && i === lines.length - 1
    const lineWidth = words.length > 0 ? measureArabic(ctx, words, font) : 0
    const total = lineWidth + (withMarker ? markerWidth + (words.length > 0 ? gap : 0) : 0)
    if (words.length > 0) drawArabic(ctx, words, font, PAGE_WIDTH / 2 + total / 2, y)
    if (withMarker) {
      ctx.font = markerFont
      ctx.textAlign = 'left'
      ctx.fillText(marker, PAGE_WIDTH / 2 - total / 2, y)
      ctx.font = bodyFont
    }
  })

  let bottom = top + textHeight
  let barLimit: number | undefined

  const translation = style.showTranslation
    ? (content.translation ?? cleanHtml(verse.translations?.[0]?.text))
    : ''
  if (translation) {
    const size = minimal ? 28 : 34
    ctx.fillStyle = minimal ? 'rgba(255,255,255,0.88)' : 'rgba(255,255,255,0.78)'
    ctx.font = `${size}px Georgia, serif`
    ctx.textAlign = 'center'
    ctx.direction = hasArabic(translation) ? 'rtl' : 'ltr'
    blur(12)
    const y = bottom + (minimal ? 44 : 70)
    const translationLines = wrapText(ctx, translation, PAGE_WIDTH - 160)
    translationLines.forEach((line, i) => ctx.fillText(line, PAGE_WIDTH / 2, y + i * size * 1.5))
    bottom = y + translationLines.length * size * 1.5
    if (!minimal) barLimit = y + (translationLines.length - 1) * size * 1.5 + size * 0.55
  }

  if (style.showTafsir && verse.tafsir) {
    const size = minimal ? 20 : 24
    ctx.fillStyle = 'rgba(212,175,55,0.75)'
    ctx.font = `${size}px "Scheherazade New", "Noto Naskh Arabic", "Amiri", serif`
    ctx.textAlign = 'center'
    ctx.direction = 'rtl'
    blur(8)
    wrapText(ctx, verse.tafsir, PAGE_WIDTH - 120, MAX_TAFSIR_LINES)
      .forEach((line, i) => ctx.fillText(line, PAGE_WIDTH / 2, bottom + 20 + i * size * 1.8))
  }

  return barLimit
}

// ── Public drawing functions ──────────────────────────────────────────────

/** Runs `draw` on the virtual page. Shadows ignore canvas scaling, hence `blur`. */
function onPage<T>(ctx: Ctx, width: number, draw: (blur: (n: number) => void) => T): T {
  const scale = width / PAGE_WIDTH
  ctx.save()
  ctx.scale(scale, scale)
  try {
    return draw((n) => { ctx.shadowBlur = n * scale })
  } finally {
    ctx.restore()
  }
}

/** Draws only the text of a segment. Used on top of a full frame to cross-fade. */
export function drawContent(
  ctx: Ctx,
  width: number,
  style: ReelStyle,
  content: ReelContent,
  opacity: number,
): number | undefined {
  return onPage(ctx, width, (blur) => {
    ctx.globalAlpha = opacity
    if (content.type === 'verse') return drawVerse(ctx, blur, style, content)
    drawIntro(ctx, blur, style, content.text)
    return undefined
  })
}

/** Draws one complete 9:16 frame. `width` is the real width of the canvas. */
export function drawFrame(
  ctx: Ctx,
  width: number,
  style: ReelStyle,
  image: HTMLImageElement | null,
  content: ReelContent | undefined,
  state: FrameState,
) {
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'

  onPage(ctx, width, (blur) => {
    drawBackground(ctx, style, image, state.animTimeMs)
    if (style.showHijriDate) drawHijriDate(ctx, blur, style.displayMode)
    if (style.displayMode === 'classic' && content?.type !== 'intro') drawSurahName(ctx, style.surahName)
  })

  const contentBottom = content && drawContent(ctx, width, style, content, state.opacity ?? 1)

  onPage(ctx, width, (blur) => {
    if (style.displayMode === 'classic' && content) drawProgressBar(ctx, state.progress, contentBottom)
    if (style.showJuzProgress && content?.type === 'verse') drawJuzBar(ctx, blur, style, content.verse)
    drawWatermark(ctx, blur, style)
  })
}

/** The still picture of a whole verse: the preview and the image fallback. */
export function drawVerseStill(
  ctx: Ctx,
  width: number,
  style: ReelStyle,
  image: HTMLImageElement | null,
  verse: Verse | undefined,
  animTimeMs: number,
) {
  const content: ReelContent | undefined = verse && { type: 'verse', verse, showMarker: true }
  drawFrame(ctx, width, style, image, content, { animTimeMs, progress: 0 })
}
