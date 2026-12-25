/**
 * Search by meaning, in the browser.
 *
 * Two lists are joined: verses that contain the words (from /api/search), then
 * verses with a near meaning. For the second list, a language model turns the
 * query into a vector, which is compared with the vectors of all verses.
 *
 * The model is big. It is only downloaded when the user asks for it, with
 * loadConceptSearch(). The browser keeps it for the next visits.
 */

import { searchAyahs } from './quran-api'

// MUST match MODEL_NAME in scripts/generate-embeddings.mjs: the vectors in
// verses.bin were made by this model and mean nothing to another one.
const MODEL_NAME = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2'

/** Model 118 MB + its vocabulary 17 MB + verse vectors 10 MB + texts 2 MB. */
const DOWNLOAD_BYTES = 118_308_126 + 17_082_913 + 9_578_496 + 2_416_332
/** Shown to the user. Includes the program that runs the model (about 5 MB). */
export const DOWNLOAD_MB = 150

export interface ConceptSearchResult {
  verse_key: string
  /** Can contain <mark> tags. */
  text: string
  translation: string
  /** 1 for verses that contain the words, else the similarity (0–1). */
  score: number
  matched: 'lexical' | 'semantic'
}

interface Meta {
  dimensions: number
  count: number
  verses: Array<{ vk: string; ar: string; tr: string }>
}

type Extractor = (
  text: string,
  options: { pooling: 'mean'; normalize: boolean },
) => Promise<{ data: Float32Array }>

interface Engine {
  extract: Extractor
  meta: Meta
  vectors: Float32Array
  translations: Map<string, string>
}

let engine: Engine | null = null
let loading: Promise<Engine> | null = null
let listeners: Array<(percent: number) => void> = []

export const isConceptSearchReady = () => engine !== null

/** True when an earlier visit already downloaded the model. */
export async function isModelOnDevice(): Promise<boolean> {
  try {
    const cache = await caches.open('transformers-cache')
    return (await cache.keys()).some((r) => r.url.includes(MODEL_NAME) && r.url.includes('.onnx'))
  } catch {
    return false
  }
}

async function download(url: string, onBytes: (n: number) => void): Promise<ArrayBuffer> {
  const response = await fetch(url)
  if (!response.ok || !response.body) throw new Error(`${url}: HTTP ${response.status}`)
  let loaded = 0
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      loaded += chunk.length
      onBytes(loaded)
      controller.enqueue(chunk)
    },
  })
  return new Response(response.body.pipeThrough(counter)).arrayBuffer()
}

async function load(): Promise<Engine> {
  const bytes = new Map<string, number>()
  const track = (file: string) => (loaded: number) => {
    bytes.set(file, loaded)
    const sum = [...bytes.values()].reduce((a, b) => a + b, 0)
    // The last percent is for starting the model.
    const percent = Math.min(99, Math.floor((sum / DOWNLOAD_BYTES) * 100))
    listeners.forEach((listener) => listener(percent))
  }

  const [extractor, metaFile, vectorFile] = await Promise.all([
    import('@huggingface/transformers').then(({ pipeline }) =>
      pipeline('feature-extraction', MODEL_NAME, {
        // 8-bit numbers: 4 times smaller, with almost the same results.
        dtype: 'q8',
        progress_callback: (event) => {
          if (event.status === 'progress') track(event.file)(event.loaded)
        },
      })),
    download('/embeddings/verses-meta.json', track('meta')),
    download('/embeddings/verses.bin', track('vectors')),
  ])

  const meta = JSON.parse(new TextDecoder().decode(metaFile)) as Meta
  const vectors = new Float32Array(vectorFile)
  if (vectors.length !== meta.count * meta.dimensions) {
    throw new Error(`verses.bin has ${vectors.length} numbers instead of ${meta.count * meta.dimensions}`)
  }
  return {
    extract: extractor as unknown as Extractor,
    meta,
    vectors,
    translations: new Map(meta.verses.map((v) => [v.vk, v.tr])),
  }
}

/** Downloads the model. Several calls share one download. */
export async function loadConceptSearch(onProgress: (percent: number) => void): Promise<void> {
  if (engine) return
  listeners.push(onProgress)
  loading ??= load()
  try {
    engine = await loading
  } finally {
    loading = null
    listeners = listeners.filter((listener) => listener !== onProgress)
  }
}

/** Verses with a near meaning, best first. The model must be ready. */
async function findSimilar(query: string, count: number, minScore: number) {
  if (!engine) throw new Error('The search model is not loaded')
  const { extract, meta, vectors } = engine
  const { data } = await extract(query, { pooling: 'mean', normalize: true })

  const scores = meta.verses.map((verse, i) => {
    let score = 0
    const offset = i * meta.dimensions
    for (let j = 0; j < meta.dimensions; j++) score += vectors[offset + j] * data[j]
    return { verse, score }
  })
  return scores.filter((s) => s.score >= minScore).sort((a, b) => b.score - a.score).slice(0, count)
}

/** Keys of verses with a near meaning, for the Ask tab. Empty without the model. */
export async function findSimilarVerseKeys(query: string, count: number): Promise<string[]> {
  if (!engine) return []
  return (await findSimilar(query, count, 0.3)).map(({ verse }) => verse.vk)
}

/** The query, and the query without prefixes: "الحزن" also finds "تحزن". */
function arabicVariants(query: string): string[] {
  const PREFIXES = ['وال', 'فال', 'بال', 'لل', 'ال', 'و', 'ف', 'ب', 'ل', 'ك', 'س']
  const stems = PREFIXES
    .filter((prefix) => query.startsWith(prefix) && query.length - prefix.length >= 3)
    .map((prefix) => query.slice(prefix.length))
  return [...new Set([query, ...stems])]
}

export async function searchByConcept(query: string, maxResults = 25): Promise<ConceptSearchResult[]> {
  const q = query.trim()
  if (q.length < 2 || !engine) return []
  const { translations } = engine

  const [lexical, similar] = await Promise.all([
    Promise.all(arabicVariants(q).map((v) => searchAyahs(v).then((r) => r.results, () => []))),
    // Similarities of related verses are usually between 0.3 and 0.6.
    findSimilar(q, maxResults, 0.32),
  ])

  const results = new Map<string, ConceptSearchResult>()
  for (const { verse_key, text } of lexical.flat()) {
    if (!results.has(verse_key)) {
      results.set(verse_key, {
        verse_key, text, translation: translations.get(verse_key) ?? '', score: 1, matched: 'lexical',
      })
    }
  }
  for (const { verse, score } of similar) {
    if (!results.has(verse.vk)) {
      results.set(verse.vk, { verse_key: verse.vk, text: verse.ar, translation: verse.tr, score, matched: 'semantic' })
    }
  }
  return [...results.values()].slice(0, maxResults)
}
