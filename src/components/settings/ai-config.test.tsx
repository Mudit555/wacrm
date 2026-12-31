import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import messages from '../../../messages/en.json';

vi.mock('@/hooks/use-auth', () => ({
  useAuth: () => ({
    accountId: 'acc-1',
    accountRole: 'owner',
    profileLoading: false,
  }),
}));

vi.mock('@/components/settings/ai-knowledge', () => ({
  AiKnowledgeCard: () => null,
}));

vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    children,
  }: {
    value?: string;
    children?: React.ReactNode;
  }) => <div data-select-value={value}>{children}</div>,
  SelectTrigger: ({
    id,
    children,
  }: {
    id?: string;
    children?: React.ReactNode;
  }) => (
    <button type="button" id={id}>
      {children}
    </button>
  ),
  SelectValue: () => null,
  SelectContent: ({ children }: { children?: React.ReactNode }) => (
    <div data-select-content="true">{children}</div>
  ),
  SelectItem: ({
    value,
    children,
  }: {
    value: string;
    children?: React.ReactNode;
  }) => <option value={value}>{children}</option>,
}));

const mockState = vi.hoisted(() => ({
  provider: 'openai' as 'openai' | 'anthropic' | 'gemini' | 'freellm',
  savedProvider: null as 'openai' | 'anthropic' | 'gemini' | 'freellm' | null,
  hasStoredKey: false,
  draftsOverride: null as Record<string, Record<string, unknown>> | null,
}));

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useState: (initial: unknown) => {
      // Bypass initial loading spinner so SSR renders the real form.
      if (initial === true) return [false, vi.fn()];
      if (initial === 'openai') return [mockState.provider, vi.fn()];
      if (initial === null) {
        // Distinguish savedProvider (starts null) from feedback banners (also null).
        if (mockState.savedProvider !== null) {
          return [mockState.savedProvider, vi.fn()];
        }
        return [null, vi.fn()];
      }
      if (initial === false && mockState.hasStoredKey) {
        return [true, vi.fn()];
      }
      if (typeof initial === 'function') {
        const computed = (initial as () => unknown)();
        if (
          computed &&
          typeof computed === 'object' &&
          'gemini' in computed &&
          'freellm' in computed &&
          mockState.draftsOverride
        ) {
          return [
            {
              ...(computed as Record<string, Record<string, unknown>>),
              ...mockState.draftsOverride,
            },
            vi.fn(),
          ];
        }
        return [computed, vi.fn()];
      }
      return actual.useState(initial);
    },
  };
});

import { AiConfig } from './ai-config';

function renderAiConfig() {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <AiConfig />
    </NextIntlClientProvider>,
  );
}

describe('AiConfig provider selector, buttons, and forms', () => {
  it('renders all 4 providers, Test API Key, and Save Configuration inside Provider & key', () => {
    mockState.provider = 'openai';
    mockState.savedProvider = null;
    mockState.hasStoredKey = false;
    mockState.draftsOverride = null;
    const html = renderAiConfig();

    expect(html).toContain('<option value="openai">OpenAI</option>');
    expect(html).toContain('<option value="anthropic">Anthropic (Claude)</option>');
    expect(html).toContain('<option value="gemini">Google Gemini</option>');
    expect(html).toContain('<option value="freellm">FreeLLM / Custom API</option>');
    expect(html).toContain('Test API Key');
    expect(html).toContain('Save Configuration');
    // Save Configuration appears inside Provider & key card as well as the bottom bar.
    expect(html.split('Save Configuration').length - 1).toBeGreaterThanOrEqual(2);
    // API key input must NOT contain fake masked dots in its value.
    expect(html).not.toContain('value="••••••••••••••••"');
  });

  it('shows API Key and Model selection fields (and hides Base URL) for Google Gemini', () => {
    mockState.provider = 'gemini';
    mockState.savedProvider = null;
    mockState.hasStoredKey = false;
    mockState.draftsOverride = {
      gemini: {
        model: 'gemini-2.5-flash',
        baseUrl: '',
        apiKey: 'AIza-unsaved-draft',
        keyEdited: true,
        geminiCustomModel: false,
      },
    };
    const html = renderAiConfig();

    expect(html).toContain('data-select-value="gemini"');
    expect(html).toContain('id="ai-model-select"');
    expect(html).toContain('<option value="gemini-2.5-flash">gemini-2.5-flash</option>');
    expect(html).toContain('<option value="gemini-2.5-pro">gemini-2.5-pro</option>');
    expect(html).toContain('<option value="__custom__">Custom model ID…</option>');
    expect(html).toContain('id="ai-key"');
    expect(html).toContain('value="AIza-unsaved-draft"');
    expect(html).not.toContain('id="ai-base-url"');
  });

  it('shows API Key, Base URL, and Model ID fields for FreeLLM / Custom API', () => {
    mockState.provider = 'freellm';
    mockState.savedProvider = null;
    mockState.hasStoredKey = false;
    mockState.draftsOverride = {
      freellm: {
        model: 'my-freellm-model',
        baseUrl: 'http://127.0.0.1:31415/v1',
        apiKey: 'freellm-draft-key',
        keyEdited: true,
        geminiCustomModel: false,
      },
    };
    const html = renderAiConfig();

    expect(html).toContain('data-select-value="freellm"');
    expect(html).toContain('id="ai-model"');
    expect(html).toContain('value="my-freellm-model"');
    expect(html).toContain('id="ai-base-url"');
    expect(html).toContain('value="http://127.0.0.1:31415/v1"');
    expect(html).toContain('id="ai-key"');
    expect(html).toContain('value="freellm-draft-key"');
  });

  it('shows a masked placeholder and saved notice without exposing or pre-filling a stored key', () => {
    mockState.provider = 'gemini';
    mockState.savedProvider = 'gemini';
    mockState.hasStoredKey = true;
    mockState.draftsOverride = null;
    const html = renderAiConfig();

    expect(html).toContain('saved — leave blank to keep');
    expect(html).toContain('API key is saved securely (encrypted)');
    expect(html).toContain('id="ai-key"');
    expect(html).toContain('value=""');
    expect(html).not.toContain('value="••••••••••••••••"');
  });
});
