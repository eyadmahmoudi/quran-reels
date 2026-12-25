'use client'

import { createContext, useContext, useState, useCallback, useEffect, useMemo, type ReactNode } from 'react'
import type { Verse, ReelConfig } from './quran-types'
import { PRESET_BACKGROUNDS } from './quran-types'
import { fetchTafsir, fetchVerses } from './quran-api'

const MAX_VERSES = 20

type LoadStatus = 'idle' | 'loading' | 'ready' | 'failed'

interface ReelContextType {
  config: ReelConfig
  setConfig: (config: Partial<ReelConfig>) => void
  verses: Verse[]
  versesStatus: LoadStatus
  /** 'failed' = missing for at least one verse. The video works without it. */
  tafsirStatus: LoadStatus
  currentVerseIndex: number
  setCurrentVerseIndex: (index: number) => void
  resetConfig: () => void
  isConfigValid: boolean
}

const defaultConfig: ReelConfig = {
  surah: null,
  startVerse: 1,
  endVerse: 1,
  reciterId: 1,
  reciterFolder: 'Abdul_Basit_Mujawwad_128kbps',
  qdcRecitationId: 1,
  background: PRESET_BACKGROUNDS[0],
  showTranslation: true,
  translationId: 20,
  displayMode: 'minimal',
  calligraphyStyle: 'nabi',
  watermark: '',
  includeIstiadha: true,
  showHijriDate: false,
  showTafsir: false,
  showJuzProgress: false,
}

const ReelContext = createContext<ReelContextType | null>(null)

export function ReelProvider({ children }: { children: ReactNode }) {
  const [config, setConfigState] = useState<ReelConfig>(defaultConfig)
  const [loadedVerses, setVerses] = useState<Verse[]>([])
  const [versesStatus, setVersesStatus] = useState<LoadStatus>('idle')
  const [tafsirs, setTafsirs] = useState<Record<string, string>>({})
  const [tafsirStatus, setTafsirStatus] = useState<LoadStatus>('idle')
  const [currentVerseIndex, setCurrentVerseIndex] = useState(0)

  useEffect(() => {
    if (!config.surah) {
      setVerses([])
      setVersesStatus('idle')
      return
    }

    let cancelled = false
    setVerses([])
    setVersesStatus('loading')

    fetchVerses(config.surah.id, {
      startVerse: config.startVerse,
      endVerse: config.endVerse,
      translationId: config.showTranslation ? config.translationId! : undefined,
    }).then((data) => {
      if (cancelled) return
      setVerses(data)
      setVersesStatus('ready')
    }).catch((err) => {
      console.error('Failed to load verses:', err)
      if (!cancelled) setVersesStatus('failed')
    })

    return () => { cancelled = true }
  }, [config.surah?.id, config.startVerse, config.endVerse, config.showTranslation, config.translationId])

  // The tafsir is loaded on its own: it does not depend on the translation, and
  // the verses stay on the screen while it loads.
  useEffect(() => {
    const count = config.endVerse - config.startVerse + 1
    if (!config.showTafsir || !config.surah || count < 1 || count > MAX_VERSES) {
      setTafsirStatus('idle')
      return
    }

    let cancelled = false
    setTafsirStatus('loading')
    const keys = Array.from({ length: count }, (_, i) => `${config.surah!.id}:${config.startVerse + i}`)
    void Promise.allSettled(keys.map(fetchTafsir)).then((results) => {
      if (cancelled) return
      const texts: Record<string, string> = {}
      results.forEach((result, i) => {
        if (result.status === 'fulfilled') texts[keys[i]] = result.value
        else console.error('Failed to load tafsir:', result.reason)
      })
      setTafsirs(texts)
      setTafsirStatus(Object.keys(texts).length === keys.length ? 'ready' : 'failed')
    })

    return () => { cancelled = true }
  }, [config.surah?.id, config.startVerse, config.endVerse, config.showTafsir])

  const verses = useMemo(
    () => loadedVerses.map((verse) => ({ ...verse, tafsir: tafsirs[verse.verse_key] })),
    [loadedVerses, tafsirs],
  )

  const setConfig = useCallback((updates: Partial<ReelConfig>) => {
    setConfigState((prev) => ({ ...prev, ...updates }))
  }, [])

  const resetConfig = useCallback(() => {
    setConfigState(defaultConfig)
    setVerses([])
    setCurrentVerseIndex(0)
  }, [])

  const isConfigValid =
    config.surah !== null &&
    config.startVerse > 0 &&
    config.endVerse >= config.startVerse &&
    config.endVerse - config.startVerse + 1 <= MAX_VERSES &&
    config.reciterId !== null

  return (
    <ReelContext.Provider value={{
      config, setConfig, verses, versesStatus, tafsirStatus,
      currentVerseIndex, setCurrentVerseIndex,
      resetConfig, isConfigValid,
    }}>
      {children}
    </ReelContext.Provider>
  )
}

export function useReel() {
  const context = useContext(ReelContext)
  if (!context) throw new Error('useReel must be used within a ReelProvider')
  return context
}
