const ENTITIES: Record<string, string> = {
  '&nbsp;': ' ', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&lt;': '<', '&gt;': '>',
}

/**
 * Plain text from the HTML the Quran API sends for translations and tafsir.
 *
 * Footnotes go first, with their content: `One,<sup foot_note=1>1</sup>` must
 * become `One,` and not `One,1`.
 */
export function cleanHtml(html: string | null | undefined): string {
  return (html ?? '')
    .replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, '')
    .replace(/<\/?(?:p|div|br|h[1-6]|li|ul|ol)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:nbsp|amp|quot|#39|apos|lt|gt);/g, (entity) => ENTITIES[entity])
    .replace(/\s+/g, ' ')
    .trim()
}
