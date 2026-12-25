'use client'

import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react'
import { useReel } from '@/lib/reel-context'
import { buildExportOptions } from '@/lib/export-options'
import { useVideoGenerator } from '@/hooks/use-video-generator'

interface GeneratorContextValue extends Omit<ReturnType<typeof useVideoGenerator>, 'generateVideo'> {
  canExport: boolean
  /** Exports the current settings. The only way to start an export. */
  exportReel: () => void
}

const GeneratorContext = createContext<GeneratorContextValue | null>(null)

export function GeneratorProvider({ children }: { children: ReactNode }) {
  const { config, verses, tafsirStatus, isConfigValid } = useReel()
  const { isGenerating, progress, error, generateVideo, cancelGeneration } = useVideoGenerator()

  const canExport = isConfigValid && verses.length > 0 && tafsirStatus !== 'loading' && !isGenerating
  const exportReel = useCallback(() => {
    const options = buildExportOptions(config, verses)
    if (options) void generateVideo(options)
  }, [config, verses, generateVideo])

  const value = useMemo(
    () => ({ isGenerating, progress, error, cancelGeneration, canExport, exportReel }),
    [isGenerating, progress, error, cancelGeneration, canExport, exportReel],
  )
  return <GeneratorContext.Provider value={value}>{children}</GeneratorContext.Provider>
}

export function useGenerator() {
  const ctx = useContext(GeneratorContext)
  if (!ctx) throw new Error('useGenerator must be used within a GeneratorProvider')
  return ctx
}
