import type { ReelConfig, Verse } from './quran-types'
import type { ReelStyle } from './reel-renderer'

/**
 * Everything an export needs. No field is optional on purpose: a setting that
 * is added to `ReelStyle` and forgotten here does not compile.
 */
export interface ReelExportOptions {
  verses: Verse[]
  style: ReelStyle
  qdcRecitationId: number | null
  reciterFolder: string
  surahId: number
  startVerse: number
  endVerse: number
  includeIstiadha: boolean
}

/** How a frame looks, for the current settings. Shared by preview and export. */
export function buildReelStyle(config: ReelConfig): ReelStyle {
  return {
    background: config.background,
    surahName: config.surah?.name_arabic ?? '',
    displayMode: config.displayMode ?? 'minimal',
    showTranslation: config.showTranslation,
    calligraphyStyle: config.calligraphyStyle ?? 'nabi',
    showHijriDate: config.showHijriDate,
    showTafsir: config.showTafsir,
    showJuzProgress: config.showJuzProgress,
    watermark: config.watermark ?? '',
  }
}

/** Builds the export from the settings, or null when nothing can be exported. */
export function buildExportOptions(config: ReelConfig, verses: Verse[]): ReelExportOptions | null {
  if (!config.surah || !config.background || verses.length === 0) return null
  return {
    verses,
    style: buildReelStyle(config),
    qdcRecitationId: config.qdcRecitationId ?? null,
    reciterFolder: config.reciterFolder || 'Abdul_Basit_Mujawwad_128kbps',
    surahId: config.surah.id,
    startVerse: config.startVerse,
    endVerse: config.endVerse,
    includeIstiadha: config.includeIstiadha,
  }
}
