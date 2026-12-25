// Short types for the big data files. The real types would make TypeScript read
// the whole Quran on every check.

declare module 'quran-json/dist/quran.json' {
  const quran: Array<{
    id: number
    name: string
    transliteration: string
    verses: Array<{ id: number; text: string }>
  }>
  export default quran
}

declare module '@/public/embeddings/verses-meta.json' {
  const meta: { verses: Array<{ vk: string; ar: string; tr: string }> }
  export default meta
}
