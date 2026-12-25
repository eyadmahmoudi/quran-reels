// A short type for a big data file. The real type would make TypeScript read the
// whole Quran on every check.

declare module '@/public/embeddings/verses-meta.json' {
  const meta: { verses: Array<{ vk: string; ar: string; tr: string }> }
  export default meta
}
