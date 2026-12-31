import type { ProviderResult } from '../types'
import { generateOpenAiCompatible } from './openai-compatible'
import type { ProviderArgs } from './shared'

/**
 * Call a FreeLLM or custom OpenAI-compatible gateway (e.g. the local
 * FreeLLMAPI desktop server at `http://127.0.0.1:31415/v1`).
 *
 * Reuses `generateOpenAiCompatible` so URL validation, SSRF protection,
 * `AI_PROVIDER_ALLOWED_PRIVATE_HOSTS` allow-listing, manual redirects,
 * timeout mapping, and usage normalization stay in one place.
 */
export async function generateFreeLlm(
  args: ProviderArgs,
): Promise<ProviderResult> {
  return generateOpenAiCompatible(args, { providerLabel: 'FreeLLM' })
}
