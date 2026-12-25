/** Talks to the Groq API. Server only: it uses the secret key. */

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions'
const DEFAULT_MODEL = 'openai/gpt-oss-120b'
const TIMEOUT_MS = 25_000

export class GroqError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
  }
}

interface GroqRequest {
  system: string
  user: string
  temperature: number
  /** Includes the tokens the model uses to think. */
  maxTokens: number
  json?: boolean
}

export async function askGroq({ system, user, temperature, maxTokens, json }: GroqRequest): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY
  if (!apiKey) throw new GroqError('GROQ_API_KEY is not set')
  const model = process.env.GROQ_MODEL?.trim() || DEFAULT_MODEL

  const response = await fetch(GROQ_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature,
      max_completion_tokens: maxTokens,
      // Other models refuse these two options.
      ...(model.startsWith('openai/gpt-oss') && { reasoning_effort: 'low', include_reasoning: false }),
      ...(json && { response_format: { type: 'json_object' } }),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new GroqError(`HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`, response.status)
  }

  const data = await response.json()
  const content: string = data.choices?.[0]?.message?.content ?? ''
  // Some other models write their reasoning in the answer itself.
  const answer = content.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim()
  if (!answer) throw new GroqError(`Empty answer (finish_reason: ${data.choices?.[0]?.finish_reason})`)
  return answer
}
