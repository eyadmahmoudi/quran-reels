import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'
import { NextRequest } from 'next/server'
import { POST } from '../app/api/ask/route'
import { checkAnswer } from '../lib/ask-answer'
import { createRateLimiter } from '../lib/rate-limit'
import { getVerse } from '../lib/verses'

interface GroqBody {
  model: string
  messages: Array<{ role: string; content: string }>
  [option: string]: unknown
}

const realFetch = globalThis.fetch
const realError = console.error
const realWarn = console.warn
let sent: GroqBody[] = []
let logged = ''
/** What the fake Groq replies to the second request (the answer). */
let reply: () => Response

const groqReply = (content: string) => Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })

beforeEach(() => {
  process.env.GROQ_API_KEY = 'not-a-real-key'
  delete process.env.GROQ_MODEL
  sent = []
  logged = ''
  reply = () => groqReply('جواب [2:255]')
  console.error = console.warn = (...args) => { logged += args.map(String).join(' ') }
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.groq.com/openai/v1/chat/completions')
    const body = JSON.parse(String(init?.body)) as GroqBody
    sent.push(body)
    return body.response_format ? groqReply('{"terms":["كرسيه","الحي القيوم"]}') : reply()
  }
})
afterEach(() => {
  globalThis.fetch = realFetch
  console.error = realError
  console.warn = realWarn
  delete process.env.GROQ_API_KEY
})

let visitor = 0
const ask = async (body: unknown, ip = `test-${visitor++}`) => {
  const response = await POST(new NextRequest('http://x/api/ask', {
    method: 'POST',
    headers: { 'x-real-ip': ip },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
  return { status: response.status, headers: response.headers, data: await response.json() }
}

const isArabicOnly = (text: string) => /[\u0600-\u06FF]/.test(text) && !/[A-Za-z]/.test(text)

test('a question gets an answer with verses from our data', async () => {
  const { status, data } = await ask({ question: 'ما فضل آية الكرسي؟' })
  assert.equal(status, 200)
  assert.deepEqual(data, { answer: 'جواب [2:255]', cited_verses: [getVerse('2:255')] })
})

test('the model and its options', async () => {
  await ask({ question: 'ما فضل آية الكرسي؟' })
  assert.equal(sent.length, 2)
  for (const body of sent) {
    assert.equal(body.model, 'openai/gpt-oss-120b')
    assert.equal(body.reasoning_effort, 'low')
    assert.equal(body.include_reasoning, false)
    assert.ok((body.max_completion_tokens as number) >= 800)
  }
  process.env.GROQ_MODEL = 'other/model'
  await ask({ question: 'ما فضل آية الكرسي؟' })
  assert.equal(sent[2].model, 'other/model')
  assert.ok(!('reasoning_effort' in sent[2]) && !('include_reasoning' in sent[2]))
})

test('questions over 300 characters are refused', async () => {
  assert.equal((await ask({ question: 'س'.repeat(300) })).status, 200)
  const count = sent.length
  const { status, data } = await ask({ question: 'س'.repeat(301) })
  assert.equal(status, 400)
  assert.ok(isArabicOnly(data.error))
  assert.equal((await ask({ question: ' ' })).status, 400)
  assert.equal((await ask({ question: 5 })).status, 400)
  assert.equal((await ask({})).status, 400)
  assert.equal((await ask('null')).status, 400)
  assert.equal((await ask('{')).status, 400)
  assert.equal((await ask({ question: 'سؤال', extra: 'x'.repeat(6000) })).status, 413)
  assert.equal(sent.length, count, 'nothing is sent to Groq')
})

test('only real verse keys are accepted, 30 at most', async () => {
  const key = (n: number) => Array.from({ length: n }, (_, i) => `2:${i + 1}`)
  assert.equal((await ask({ question: 'سؤال', verse_keys: key(30) })).status, 200)
  const count = sent.length
  for (const verse_keys of [key(31), ['2:287'], ['115:1'], ['2:0'], ['any text'], [{ vk: '2:1', ar: 'x' }], [5], '2:1']) {
    assert.equal((await ask({ question: 'سؤال', verse_keys })).status, 400, JSON.stringify(verse_keys))
  }
  assert.equal(sent.length, count, 'nothing is sent to Groq')
})

test('text from the browser never reaches the model as a verse', async () => {
  await ask({ question: 'سؤال', verse_keys: ['108:1'], candidates: [{ vk: '108:1', ar: 'نص مزور', tr: 'fake' }] })
  const prompt = sent[1].messages[1].content
  assert.ok(prompt.includes('[108:1]') && prompt.includes(getVerse('108:1')!.translation))
  assert.ok(!prompt.includes('نص مزور') && !prompt.includes('fake'))
})

test('10 questions per 10 minutes for each visitor', async () => {
  for (let i = 0; i < 10; i++) assert.equal((await ask({ question: 'سؤال' }, 'busy')).status, 200)
  const { status, headers, data } = await ask({ question: 'سؤال' }, 'busy')
  assert.equal(status, 429)
  assert.ok(isArabicOnly(data.error))
  assert.ok(Number(headers.get('retry-after')) > 0)
  assert.equal((await ask({ question: 'سؤال' }, 'other')).status, 200)

  const wait = createRateLimiter(2, 1000)
  assert.deepEqual([wait('a', 0), wait('a', 400), wait('a', 500), wait('b', 500)], [0, 0, 500, 0])
  assert.deepEqual([wait('a', 1000), wait('a', 1001)], [0, 399])
})

test('users see a short Arabic message, the details go to the logs', async () => {
  const secret = 'Rate limit reached for organization org_123'
  for (const [status, expected] of [[429, 503], [500, 502], [401, 502]]) {
    reply = () => Response.json({ error: { message: secret } }, { status })
    logged = ''
    const result = await ask({ question: 'سؤال' })
    assert.equal(result.status, expected)
    assert.deepEqual(Object.keys(result.data), ['error'])
    assert.ok(isArabicOnly(result.data.error), result.data.error)
    assert.ok(logged.includes('org_123'))
  }

  reply = () => groqReply('')
  assert.equal((await ask({ question: 'سؤال' })).status, 502)

  delete process.env.GROQ_API_KEY
  const missing = await ask({ question: 'سؤال' })
  assert.equal(missing.status, 503)
  assert.ok(isArabicOnly(missing.data.error))
})

test('verse text written by the model is removed', () => {
  const allowed = new Set(['2:255', '3:18'])
  const check = (raw: string) => checkAnswer(raw, allowed)
  assert.equal(check('قال تعالى: ﴿نص كتبه النموذج﴾ [2:255].').answer, 'قال تعالى: [2:255].')
  assert.equal(check('It says "one two three four five" [2:255].').answer, 'It says [2:255].')
  assert.equal(check('كلمة «الكرسي» تعني العلم.').answer, 'كلمة «الكرسي» تعني العلم.')
  assert.equal(check('**مهم** <think>').answer, 'مهم <think>')
})

test('only verses the model received can be cited', () => {
  const allowed = new Set(['2:255', '3:18'])
  const { answer, cited } = checkAnswer('أ [٢:٢٥٥] ب [9:9] ج 【3:18】 د [2:255, 3:18]', allowed)
  assert.equal(answer, 'أ [2:255] ب ج [3:18] د [2:255] [3:18]')
  assert.deepEqual(cited, [getVerse('2:255'), getVerse('3:18')])
})

test('the big search model is only loaded after a click', () => {
  const page = readFileSync('components/quran/ayah-search.tsx', 'utf8')
  assert.equal(page.match(/loadConceptSearch\(/g)?.length, 1)
  assert.match(page, /onClick=\{loadModel\}/)
  assert.doesNotMatch(page, /requestIdleCallback|preload/)
})
