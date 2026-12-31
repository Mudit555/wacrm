import { AiError, type ChatMessage, type ProviderResult } from '../types'
import { MAX_OUTPUT_TOKENS } from '../defaults'
import {
  mergeConsecutive,
  normalizeUsage,
  toNetworkError,
  type ProviderArgs,
} from './shared'
import { getT } from '@/lib/i18n/translate'

const t = getT('LibErrors')

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models'

interface GeminiContentPart {
  text?: string
  thought?: boolean
}

interface GeminiContent {
  role: 'user' | 'model'
  parts: { text: string }[]
}

interface GeminiResponse {
  candidates?: {
    content?: {
      parts?: GeminiContentPart[]
    }
    finishReason?: string
  }[]
  promptFeedback?: {
    blockReason?: string
  }
  usageMetadata?: {
    promptTokenCount?: number
    candidatesTokenCount?: number
    totalTokenCount?: number
  }
}

interface GeminiErrorBody {
  error?: {
    message?: string
    status?: string
    details?: { reason?: string }[]
  }
}

function validateGeminiModel(model: string): string {
  const trimmed = model.trim()
  if (
    !trimmed ||
    trimmed.includes('..') ||
    /[/\\?#\s]/.test(trimmed)
  ) {
    throw new AiError(`Invalid Gemini model ID: ${model || '(empty)'}`, {
      code: 'invalid_model',
      status: 400,
    })
  }
  return trimmed
}

/**
 * Gemini's generateContent API expects alternating `user` / `model`
 * turns starting with `user`. Merge consecutive same-role turns, drop
 * any leading assistant turns, and guarantee a non-empty payload.
 */
function normalizeForGemini(messages: ChatMessage[]): GeminiContent[] {
  const merged = mergeConsecutive(messages)
  while (merged.length > 0 && merged[0].role === 'assistant') {
    merged.shift()
  }
  if (merged.length === 0) {
    return [
      {
        role: 'user',
        parts: [{ text: '(The customer has not sent a message yet.)' }],
      },
    ]
  }
  return merged.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }))
}

async function geminiHttpError(res: Response): Promise<AiError> {
  let detail = ''
  let isInvalidKeyDetail = false
  try {
    const body = (await res.json()) as GeminiErrorBody
    detail = body?.error?.message ?? ''
    const hasKeyReason =
      body?.error?.details?.some((d) => d.reason === 'API_KEY_INVALID') ?? false
    if (
      hasKeyReason ||
      /api key not valid|invalid api key/i.test(detail)
    ) {
      isInvalidKeyDetail = true
    }
  } catch {
    // Non-JSON error body — fall back to status line.
  }

  const { status } = res
  const code =
    status === 401 || status === 403 || (status === 400 && isInvalidKeyDetail)
      ? 'invalid_key'
      : status === 429
        ? 'rate_limited'
        : 'provider_error'
  const base =
    code === 'invalid_key'
      ? t('ai.invalidKey', { provider: 'Gemini' })
      : code === 'rate_limited'
        ? t('ai.rateLimited', { provider: 'Gemini' })
        : t('ai.apiError', { provider: 'Gemini', status: String(status) })

  if (!detail) {
    if (status === 404) {
      detail = 'Gemini model not found — verify the model ID.'
    } else if (status === 502 || status === 503 || status === 504) {
      detail = 'Gemini is temporarily unavailable.'
    }
  }

  return new AiError(detail ? `${base}: ${detail}` : base, {
    code,
    status: code === 'invalid_key' ? 401 : 502,
  })
}

/**
 * Call Google Gemini's generateContent REST endpoint with the caller's
 * own API key sent via the `x-goog-api-key` header (never in the URL).
 */
export async function generateGemini(args: ProviderArgs): Promise<ProviderResult> {
  const { apiKey, model, systemPrompt, messages, timeoutMs } = args
  const safeModel = validateGeminiModel(model)
  const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(safeModel)}:generateContent`

  const payload: Record<string, unknown> = {
    contents: normalizeForGemini(messages),
    generationConfig: {
      maxOutputTokens: MAX_OUTPUT_TOKENS,
    },
  }
  if (systemPrompt.trim()) {
    payload.system_instruction = {
      parts: [{ text: systemPrompt }],
    }
  }

  let res: Response
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    throw toNetworkError(err, { provider: 'Gemini', endpoint })
  }

  if (!res.ok) {
    throw await geminiHttpError(res)
  }

  const data = (await res.json().catch(() => null)) as GeminiResponse | null
  const text = data?.candidates?.[0]?.content?.parts
    ?.filter((part) => !part.thought && typeof part.text === 'string')
    .map((part) => part.text)
    .join('')
    .trim()

  if (!text) {
    const reason =
      data?.promptFeedback?.blockReason ?? data?.candidates?.[0]?.finishReason
    const base = t('ai.emptyResponse', { provider: 'Gemini' })
    throw new AiError(reason ? `${base} (${reason})` : base, {
      code: 'empty_response',
    })
  }

  const usage = normalizeUsage({
    prompt: data?.usageMetadata?.promptTokenCount,
    completion: data?.usageMetadata?.candidatesTokenCount,
    total: data?.usageMetadata?.totalTokenCount,
  })

  return { text, usage }
}
