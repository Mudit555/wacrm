import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateGemini } from './gemini'
import { AiError } from '../types'

afterEach(() => vi.unstubAllGlobals())

describe('generateGemini', () => {
  it('calls generateContent with x-goog-api-key header, system_instruction, and mapped history', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  { text: 'internal reasoning', thought: true },
                  { text: 'Hello from Gemini!' },
                ],
              },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: {
            promptTokenCount: 24,
            candidatesTokenCount: 6,
            totalTokenCount: 30,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await generateGemini({
      apiKey: 'AIza-test-key',
      model: 'gemini-2.5-flash',
      systemPrompt: 'Be helpful and concise.',
      messages: [
        { role: 'assistant', content: 'Leading greeting to drop' },
        { role: 'user', content: 'Hi' },
        { role: 'user', content: 'Need pricing info' },
        { role: 'assistant', content: 'Sure, which plan?' },
        { role: 'user', content: 'Pro plan' },
      ],
      timeoutMs: 5000,
    })

    expect(result).toEqual({
      text: 'Hello from Gemini!',
      usage: { promptTokens: 24, completionTokens: 6, totalTokens: 30 },
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    )
    expect(url).not.toContain('AIza-test-key')
    expect(init.headers['x-goog-api-key']).toBe('AIza-test-key')

    const body = JSON.parse(init.body)
    expect(body.system_instruction).toEqual({
      parts: [{ text: 'Be helpful and concise.' }],
    })
    expect(body.contents).toEqual([
      { role: 'user', parts: [{ text: 'Hi\n\nNeed pricing info' }] },
      { role: 'model', parts: [{ text: 'Sure, which plan?' }] },
      { role: 'user', parts: [{ text: 'Pro plan' }] },
    ])
    expect(body.generationConfig).toEqual({ maxOutputTokens: 1024 })
  })

  it('sends a fallback user turn when only assistant messages exist', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Ready to help.' }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    await generateGemini({
      apiKey: 'AIza-test-key',
      model: 'gemini-2.5-flash',
      systemPrompt: '',
      messages: [{ role: 'assistant', content: 'Welcome!' }],
      timeoutMs: 5000,
    })

    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.system_instruction).toBeUndefined()
    expect(body.contents).toHaveLength(1)
    expect(body.contents[0].role).toBe('user')
  })

  it('maps Gemini HTTP 400 API_KEY_INVALID to invalid_key (401)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              message: 'API key not valid. Please pass a valid API key.',
              status: 'INVALID_ARGUMENT',
              details: [{ reason: 'API_KEY_INVALID' }],
            },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )

    await expect(
      generateGemini({
        apiKey: 'bad-key',
        model: 'gemini-2.5-flash',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Hi' }],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({ code: 'invalid_key', status: 401 })
  })

  it('maps 429 to rate_limited', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ error: { message: 'Quota exceeded' } }),
          { status: 429, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )

    await expect(
      generateGemini({
        apiKey: 'AIza-test',
        model: 'gemini-2.5-flash',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Hi' }],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({ code: 'rate_limited', status: 502 })
  })

  it('throws empty_response with blockReason when blocked', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            candidates: [],
            promptFeedback: { blockReason: 'SAFETY' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )

    await expect(
      generateGemini({
        apiKey: 'AIza-test',
        model: 'gemini-2.5-flash',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Hi' }],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({ code: 'empty_response' })
  })

  it('rejects invalid model IDs that could alter the request path', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      generateGemini({
        apiKey: 'AIza-test',
        model: '../other/endpoint',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Hi' }],
        timeoutMs: 5000,
      }),
    ).rejects.toBeInstanceOf(AiError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
