import type { ReelConfig, Surah, Verse } from '../lib/quran-types'

export const surah = { id: 112, name_arabic: 'الإخلاص', name_simple: 'Al-Ikhlas', verses_count: 4 } as Surah

export const config: ReelConfig = {
  surah,
  startVerse: 1,
  endVerse: 2,
  reciterId: 8,
  reciterFolder: 'Alafasy_128kbps',
  qdcRecitationId: 7,
  background: { id: 'royal-blue', name: 'Royal Blue', type: 'gradient', value: 'royal' },
  showTranslation: true,
  translationId: 20,
  displayMode: 'classic',
  calligraphyStyle: 'reem-kufi',
  watermark: 'name',
  includeIstiadha: true,
  showHijriDate: true,
  showTafsir: true,
  showJuzProgress: true,
}

export const verse = {
  id: 6222,
  verse_number: 1,
  verse_key: '112:1',
  juz_number: 30,
  hizb_number: 60,
  text_uthmani: 'قُلْ هُوَ ٱللَّهُ أَحَدٌ',
  translations: [{ id: 1, resource_id: 20, text: 'Say, "He is Allāh, [who is] One,' }],
} as Verse
