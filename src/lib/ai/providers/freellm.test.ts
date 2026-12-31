import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/webhooks/pinned-fetch', () => ({
  pinnedFetch: (url: string, init: RequestInit) => globalThis.fetch(url, init),
  isBlockedDestinationError: () => false,
}))
import { generateFreeLlm } from './freellm'

afterEach(() => vi.unstubAllGlobals())

describe('generateFreeLlm', () => {
  it('calls the local FreeLLMAPI gateway when 127.0.0.1 is allow-listed', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Reply from FreeLLM' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const previous = process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = '127.0.0.1'
    try {
      const result = await generateFreeLlm({
        apiKey: 'freellm-test-key',
        model: 'custom-free-model',
        systemPrompt: 'You are a helpful CRM assistant.',
        messages: [{ role: 'user', content: 'Hello!' }],
        timeoutMs: 5000,
        baseUrl: 'http://127.0.0.1:31415/v1',
      })

      expect(result).toEqual({
        text: 'Reply from FreeLLM',
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      })
      const [url, init] = fetchMock.mock.calls[0]
      expect(url).toBe('http://127.0.0.1:31415/v1/chat/completions')
      expect(init.headers.Authorization).toBe('Bearer freellm-test-key')
      expect(init.redirect).toBe('manual')
      expect(JSON.parse(init.body)).toMatchObject({
        model: 'custom-free-model',
        messages: [
          { role: 'system', content: 'You are a helpful CRM assistant.' },
          { role: 'user', content: 'Hello!' },
        ],
      })
    } finally {
      if (previous === undefined) delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
      else process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = previous
    }
  })

  it('uses FreeLLM label in HTTP error messages', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ error: { message: 'Invalid bearer token' } }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )

    const previous = process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = '127.0.0.1'
    try {
      await expect(
        generateFreeLlm({
          apiKey: 'wrong-key',
          model: 'custom-model',
          systemPrompt: 'sys',
          messages: [{ role: 'user', content: 'Hi' }],
          timeoutMs: 5000,
          baseUrl: 'http://127.0.0.1:31415/v1',
        }),
      ).rejects.toMatchObject({
        code: 'invalid_key',
        status: 401,
        message: expect.stringContaining('FreeLLM'),
      })
    } finally {
      if (previous === undefined) delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
      else process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = previous
    }
  })

  it('blocks localhost http URLs when AI_PROVIDER_ALLOWED_PRIVATE_HOSTS is unset', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const previous = process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    try {
      await expect(
        generateFreeLlm({
          apiKey: 'freellm-test-key',
          model: 'custom-model',
          systemPrompt: 'sys',
          messages: [{ role: 'user', content: 'Hi' }],
          timeoutMs: 5000,
          baseUrl: 'http://127.0.0.1:31415/v1',
        }),
      ).rejects.toMatchObject({ code: 'invalid_base_url', status: 400 })
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      if (previous === undefined) delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
      else process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = previous
    }
  })
})
