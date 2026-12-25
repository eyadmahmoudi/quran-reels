'use client'

import { useSyncExternalStore } from 'react'
import { COMPUTER_SIZE, getExportSize, type ExportSize } from '@/lib/export-format'

const never = () => () => {}

/** The size the export will really have on this device. */
export function useExportSize(): ExportSize {
  return useSyncExternalStore(never, () => getExportSize(), () => COMPUTER_SIZE)
}
