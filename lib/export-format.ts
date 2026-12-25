/** What the browser can record, and at which size. */

export interface ExportSize {
  width: number
  height: number
  videoBitsPerSecond: number
}

export const COMPUTER_SIZE: ExportSize = { width: 1080, height: 1920, videoBitsPerSecond: 8_000_000 }
/** Recording runs in real time: a weak phone would drop frames at full size. */
export const PHONE_SIZE: ExportSize = { width: 720, height: 1280, videoBitsPerSecond: 4_000_000 }

type DeviceInfo = Pick<Navigator, 'userAgent' | 'maxTouchPoints'>

export function getExportSize(device: DeviceInfo = navigator): ExportSize {
  const mobile = /Android|iPhone|iPad|iPod|Mobi/i.test(device.userAgent)
  // iPads say they are Macs, but no Mac has a touch screen.
  const iPad = /Macintosh/.test(device.userAgent) && device.maxTouchPoints > 1
  return mobile || iPad ? PHONE_SIZE : COMPUTER_SIZE
}

export const RECORDING_TYPES = [
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4;codecs=h264,aac',
  'video/mp4',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]

/** First format this browser can record (MP4 preferred), or null if none. */
export function pickRecordingType(
  isSupported: ((type: string) => boolean) | undefined = typeof MediaRecorder === 'undefined'
    ? undefined
    : (type) => MediaRecorder.isTypeSupported(type),
): string | null {
  if (!isSupported) return null
  return RECORDING_TYPES.find((type) => isSupported(type)) ?? null
}
