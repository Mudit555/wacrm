import { AiError, type AiUsage, type ChatMessage } from '../types'
import { getT } from '@/lib/i18n/translate'

const t = getT('LibErrors')

// ============================================================
// Bits shared by the OpenAI + Anthropic adapters.
// ============================================================

export interface ProviderArgs {
  apiKey: string
  model: string
  systemPrompt: string
  messages: ChatMessage[]
  timeoutMs: number
  /** Custom OpenAI-compatible base URL; omitted for native providers. */
  baseUrl?: string | null
}

/**
 * Coerce a provider's usage block into our normalized `AiUsage`, tolerant
 * of missing/partial fields (providers differ and older API versions may
 * omit counts). Returns null when there's nothing usable, so logging can
 * distinguish "no usage reported" from "zero tokens". `total` falls back
 * to prompt + completion when the provider doesn't send it (Anthropic).
 */
export function normalizeUsage(raw: {
  prompt?: unknown
  completion?: unknown
  total?: unknown
}): AiUsage | null {
  const num = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0
  const promptTokens = num(raw.prompt)
  const completionTokens = num(raw.completion)
  const total = num(raw.total)
  const totalTokens = total > 0 ? total : promptTokens + completionTokens
  if (promptTokens === 0 && completionTokens === 0 && totalTokens === 0) {
    return null
  }
  return { promptTokens, completionTokens, totalTokens }
}

export interface NetworkErrorContext {
  /** Human-readable provider name (e.g. "FreeLLM", "Gemini"). */
  provider?: string
  /** Sanitized endpoint URL (origin + path only — never query/credentials). */
  endpoint?: string
}

interface CauseLike {
  name?: unknown
  code?: unknown
  message?: unknown
  address?: unknown
  port?: unknown
  syscall?: unknown
  errors?: unknown[]
}

function sanitizeEndpoint(raw?: string): string | undefined {
  if (!raw) return undefined
  try {
    const parsed = new URL(raw)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return undefined
  }
}

function extractRootCause(err: unknown): {
  code?: string
  message?: string
  address?: string
  port?: number
} {
  let current: unknown = err
  let code: string | undefined
  let message: string | undefined
  let address: string | undefined
  let port: number | undefined

  for (let depth = 0; current && typeof current === 'object' && depth < 5; depth++) {
    const obj = current as CauseLike
    if (Array.isArray(obj.errors) && obj.errors.length > 0) {
      current = obj.errors[0]
      continue
    }
    if (!code && typeof obj.code === 'string' && obj.code) {
      code = obj.code
    }
    if (!address && typeof obj.address === 'string' && obj.address) {
      address = obj.address
    }
    if (port === undefined && typeof obj.port === 'number' && Number.isFinite(obj.port)) {
      port = obj.port
    }
    if (typeof obj.message === 'string' && obj.message.trim() && obj.message !== 'fetch failed') {
      message = obj.message.trim()
    }
    current = (current as { cause?: unknown }).cause
  }

  return { code, message, address, port }
}

const TIMEOUT_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
])

const TLS_CODE_RE = /^(CERT_|UNABLE_TO_VERIFY_|SELF_SIGNED_CERT|DEPTH_ZERO_SELF_SIGNED|ERR_TLS_|ERR_SSL_)/

/** Map a fetch rejection (timeout / refused / DNS / TLS / reset) to a typed AiError
 *  without ever logging or leaking API keys, headers, or request bodies. */
export function toNetworkError(
  err: unknown,
  context: NetworkErrorContext = {},
): AiError {
  const provider = context.provider ?? 'AI provider'
  const endpoint = sanitizeEndpoint(context.endpoint)
  const target = endpoint ?? provider

  const errName = err instanceof Error ? err.name : ''
  const root = extractRootCause(err)

  if (
    (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
    errName === 'TimeoutError' ||
    (root.code && TIMEOUT_CODES.has(root.code))
  ) {
    console.warn('[ai provider] request timed out', {
      provider,
      endpoint,
      code: root.code ?? errName,
    })
    return new AiError(t('ai.timeout'), {
      code: 'timeout',
      status: 504,
    })
  }

  let reason: string
  if (root.code === 'ECONNREFUSED') {
    const addr = root.address && root.port ? ` (${root.address}:${root.port})` : ''
    reason = `Connection refused by ${target}${addr}. Make sure the ${provider} server/gateway is running and accepting connections.`
  } else if (root.code === 'ENOTFOUND' || root.code === 'EAI_AGAIN') {
    reason = `DNS lookup failed for ${target} (${root.code}). Check the endpoint URL hostname and your network connection.`
  } else if (root.code === 'ECONNRESET' || root.code === 'UND_ERR_SOCKET' || root.code === 'EPIPE') {
    reason = `Connection to ${target} was reset (${root.code}). The server may have closed the connection or restarted.`
  } else if (root.code === 'ENETUNREACH' || root.code === 'EHOSTUNREACH') {
    reason = `Network route to ${target} is unreachable (${root.code}). Check the endpoint address and network/firewall settings.`
  } else if (root.code && TLS_CODE_RE.test(root.code)) {
    reason = `TLS/SSL error connecting to ${target} (${root.code}). Verify the HTTPS certificate and URL.`
  } else if (root.code && root.message) {
    reason = `${root.message} (${root.code})`
  } else if (root.code) {
    reason = `${target} unreachable (${root.code})`
  } else if (root.message) {
    reason = root.message
  } else {
    reason = err instanceof Error ? err.message : String(err)
  }

  console.warn('[ai provider] network error', {
    provider,
    endpoint,
    code: root.code ?? null,
    address: root.address ?? null,
    port: root.port ?? null,
  })

  return new AiError(t('ai.unreachable', { message: reason }), {
    code: 'network_error',
    status: 502,
  })
}

/** Build a typed AiError from a non-2xx provider response, pulling the
 *  provider's own error message out of the JSON body when present. */
export async function providerHttpError(
  provider: string,
  res: Response,
): Promise<AiError> {
  let detail = ''
  try {
    const body = (await res.json()) as { error?: { message?: string } | string }
    detail =
      typeof body?.error === 'string'
        ? body.error
        : (body?.error?.message ?? '')
  } catch {
    // Non-JSON error body — fall back to the status line.
  }

  const { status } = res
  const code =
    status === 401 || status === 403
      ? 'invalid_key'
      : status === 429
        ? 'rate_limited'
        : 'provider_error'
  const base =
    code === 'invalid_key'
      ? t('ai.invalidKey', { provider })
      : code === 'rate_limited'
        ? t('ai.rateLimited', { provider })
        : t('ai.apiError', { provider, status: String(status) })

  if (!detail) {
    if (status === 404) {
      detail = 'Endpoint or model not found — verify the Base URL and model ID.'
    } else if (status === 502 || status === 503 || status === 504) {
      detail = 'Provider is temporarily unavailable.'
    }
  }

  return new AiError(detail ? `${base}: ${detail}` : base, {
    code,
    // Surface an auth failure as 401 so the settings "Test key" button
    // can show "invalid key"; everything else is an upstream 502.
    status: code === 'invalid_key' ? 401 : 502,
  })
}

/**
 * Collapse consecutive same-role turns into one (joined with blank
 * lines). Anthropic requires strictly alternating roles; merging is
 * also harmless for OpenAI and keeps the transcript compact.
 */
export function mergeConsecutive(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const m of messages) {
    const last = out[out.length - 1]
    if (last && last.role === m.role) {
      last.content = `${last.content}\n\n${m.content}`
    } else {
      out.push({ role: m.role, content: m.content })
    }
  }
  return out
}
