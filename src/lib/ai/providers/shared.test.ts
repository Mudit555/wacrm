import { describe, expect, it, vi } from 'vitest'
import { providerHttpError, toNetworkError } from './shared'

describe('toNetworkError', () => {
  it('explains ECONNREFUSED with host, address, and port instead of bare fetch failed', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const err = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:31415'), {
        code: 'ECONNREFUSED',
        address: '127.0.0.1',
        port: 31415,
      }),
    })

    const mapped = toNetworkError(err, {
      provider: 'FreeLLM',
      endpoint: 'http://127.0.0.1:31415/v1/chat/completions?secret=should-not-leak',
    })

    expect(mapped.code).toBe('network_error')
    expect(mapped.status).toBe(502)
    expect(mapped.message).toContain('Connection refused')
    expect(mapped.message).toContain('http://127.0.0.1:31415/v1/chat/completions')
    expect(mapped.message).toContain('127.0.0.1:31415')
    expect(mapped.message).toContain('FreeLLM')
    expect(mapped.message).not.toContain('should-not-leak')
  })

  it('unwraps AggregateError causes (e.g. localhost IPv6+IPv4 ECONNREFUSED)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const agg = new AggregateError(
      [
        Object.assign(new Error('connect ECONNREFUSED ::1:31415'), {
          code: 'ECONNREFUSED',
          address: '::1',
          port: 31415,
        }),
        Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:31415'), {
          code: 'ECONNREFUSED',
          address: '127.0.0.1',
          port: 31415,
        }),
      ],
      '',
    )
    const err = new TypeError('fetch failed', { cause: agg })

    const mapped = toNetworkError(err, {
      provider: 'FreeLLM',
      endpoint: 'http://localhost:31415/v1/chat/completions',
    })

    expect(mapped.code).toBe('network_error')
    expect(mapped.message).toContain('Connection refused')
    expect(mapped.message).toContain('31415')
  })

  it('explains DNS errors (ENOTFOUND)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const err = new TypeError('fetch failed', {
      cause: Object.assign(new Error('getaddrinfo ENOTFOUND bad.example'), {
        code: 'ENOTFOUND',
      }),
    })

    const mapped = toNetworkError(err, {
      provider: 'Gemini',
      endpoint: 'https://bad.example/v1beta/models/gemini-2.5-flash:generateContent',
    })

    expect(mapped.code).toBe('network_error')
    expect(mapped.message).toContain('DNS lookup failed')
    expect(mapped.message).toContain('ENOTFOUND')
  })

  it('explains TLS certificate errors', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const err = new TypeError('fetch failed', {
      cause: Object.assign(new Error('self-signed certificate'), {
        code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
      }),
    })

    const mapped = toNetworkError(err, {
      provider: 'FreeLLM',
      endpoint: 'https://selfsigned.example/v1/chat/completions',
    })

    expect(mapped.code).toBe('network_error')
    expect(mapped.message).toContain('TLS/SSL error')
    expect(mapped.message).toContain('DEPTH_ZERO_SELF_SIGNED_CERT')
  })

  it('explains connection resets (ECONNRESET)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const err = new TypeError('fetch failed', {
      cause: Object.assign(new Error('read ECONNRESET'), {
        code: 'ECONNRESET',
      }),
    })

    const mapped = toNetworkError(err, {
      provider: 'FreeLLM',
      endpoint: 'http://127.0.0.1:31415/v1/chat/completions',
    })

    expect(mapped.code).toBe('network_error')
    expect(mapped.message).toContain('reset')
    expect(mapped.message).toContain('ECONNRESET')
  })

  it('maps TimeoutError and undici timeout codes to timeout (504)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const domTimeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    expect(toNetworkError(domTimeout, { provider: 'FreeLLM' })).toMatchObject({
      code: 'timeout',
      status: 504,
    })

    const connectTimeout = new TypeError('fetch failed', {
      cause: Object.assign(new Error('Connect Timeout Error'), {
        code: 'UND_ERR_CONNECT_TIMEOUT',
      }),
    })
    expect(toNetworkError(connectTimeout, { provider: 'FreeLLM' })).toMatchObject({
      code: 'timeout',
      status: 504,
    })
  })
})

describe('providerHttpError', () => {
  it('adds a helpful fallback message for empty 404 and 503 responses', async () => {
    const r404 = new Response('Not Found', { status: 404 })
    const err404 = await providerHttpError('FreeLLM', r404)
    expect(err404.code).toBe('provider_error')
    expect(err404.message).toContain('Endpoint or model not found')

    const r503 = new Response('', { status: 503 })
    const err503 = await providerHttpError('FreeLLM', r503)
    expect(err503.code).toBe('provider_error')
    expect(err503.message).toContain('temporarily unavailable')
  })
})
