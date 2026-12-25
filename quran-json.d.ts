// The real types would make TypeScript read the whole Quran on every check.
declare module 'quran-json/dist/quran.json' {
  const quran: Array<{ id: number; verses: Array<{ id: number; text: string }> }>
  export default quran
}
