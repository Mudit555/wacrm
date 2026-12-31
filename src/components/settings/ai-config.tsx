'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  Loader2,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  Save,
  Trash2,
  Eye,
  EyeOff,
  Lock,
} from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { canEditSettings } from '@/lib/auth/roles';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SettingsPanelHead } from './settings-panel-head';
import { AiKnowledgeCard } from './ai-knowledge';
import {
  AI_GEMINI_MODEL_SUGGESTIONS,
  AI_PROVIDER_DEFAULT_MODEL,
  FREELLM_DEFAULT_BASE_URL,
} from '@/lib/ai/defaults';
import { isOpenAiCompatibleProvider, type AiProvider } from '@/lib/ai/types';
import type { AccountMember } from '@/types';
import { fetchAccountMembers, memberLabel } from '@/lib/account/members';
import { useTranslations } from 'next-intl';
import { invalidateAiAccountStatus } from '@/lib/ai/account-status-cache';

// Radix/Base UI Select can't use an empty-string item value, so the "leave
// unassigned" choice gets a sentinel that maps to null in the payload.
const HANDOFF_QUEUE = '__queue__';

const GEMINI_CUSTOM_MODEL = '__custom__';

const PROVIDER_LABEL: Record<'openai' | 'anthropic', string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic (Claude)',
};

const KEY_PLACEHOLDER: Record<AiProvider, string> = {
  openai: 'sk-...',
  anthropic: 'sk-ant-...',
  openai_compatible: 'your-api-key',
  gemini: 'AIza...',
  freellm: 'your-freellm-api-key',
};

interface ProviderDraft {
  model: string;
  baseUrl: string;
  apiKey: string;
  keyEdited: boolean;
  geminiCustomModel: boolean;
}

interface ActionFeedback {
  kind: 'success' | 'error';
  message: string;
}

function isGeminiSuggestedModel(value: string): boolean {
  return (AI_GEMINI_MODEL_SUGGESTIONS as readonly string[]).includes(value);
}

function createInitialDrafts(): Record<AiProvider, ProviderDraft> {
  return {
    openai: {
      model: AI_PROVIDER_DEFAULT_MODEL.openai,
      baseUrl: '',
      apiKey: '',
      keyEdited: false,
      geminiCustomModel: false,
    },
    anthropic: {
      model: AI_PROVIDER_DEFAULT_MODEL.anthropic,
      baseUrl: '',
      apiKey: '',
      keyEdited: false,
      geminiCustomModel: false,
    },
    gemini: {
      model: AI_PROVIDER_DEFAULT_MODEL.gemini,
      baseUrl: '',
      apiKey: '',
      keyEdited: false,
      geminiCustomModel: false,
    },
    freellm: {
      model: '',
      baseUrl: FREELLM_DEFAULT_BASE_URL,
      apiKey: '',
      keyEdited: false,
      geminiCustomModel: false,
    },
    openai_compatible: {
      model: '',
      baseUrl: '',
      apiKey: '',
      keyEdited: false,
      geminiCustomModel: false,
    },
  };
}

export function AiConfig() {
  const { accountId, accountRole, profileLoading } = useAuth();
  const canEdit = accountRole ? canEditSettings(accountRole) : false;
  const t = useTranslations('Settings.aiConfig');
  const tRef = useRef(t);
  tRef.current = t;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removing, setRemoving] = useState(false);

  const [configured, setConfigured] = useState(false);
  const [savedProvider, setSavedProvider] = useState<AiProvider | null>(null);
  const [provider, setProvider] = useState<AiProvider>('openai');
  // Keep independent unsaved drafts per provider so switching tabs/providers
  // or receiving a re-render never overwrites what the user typed.
  const [drafts, setDrafts] = useState<Record<AiProvider, ProviderDraft>>(
    createInitialDrafts,
  );
  const [showKey, setShowKey] = useState(false);
  const [hasStoredKey, setHasStoredKey] = useState(false);

  // Embeddings key stays separate from chat provider keys and never uses
  // fake masked dots as the input `value`.
  const [embeddingsKey, setEmbeddingsKey] = useState('');
  const [embeddingsKeyEdited, setEmbeddingsKeyEdited] = useState(false);
  const [clearEmbeddings, setClearEmbeddings] = useState(false);
  const [hasStoredEmbeddingsKey, setHasStoredEmbeddingsKey] = useState(false);

  const [systemPrompt, setSystemPrompt] = useState('');
  const [isActive, setIsActive] = useState(false);
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(false);
  const [maxPerConversation, setMaxPerConversation] = useState(3);
  // Empty string = leave unassigned (shared queue).
  const [handoffAgentId, setHandoffAgentId] = useState('');
  const [members, setMembers] = useState<AccountMember[]>([]);

  const [testFeedback, setTestFeedback] = useState<ActionFeedback | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<ActionFeedback | null>(null);

  // Guard keyed on the account so an in-place account switch refetches,
  // while re-renders / auth refreshes on the same account never touch drafts.
  const loadedAccountIdRef = useRef<string | null>(null);
  // Set to true on any user edit so an in-flight initial fetch can never
  // overwrite fields the user already started typing into.
  const userEditedRef = useRef(false);

  const currentDraft = drafts[provider];
  const usesBaseUrl = isOpenAiCompatibleProvider(provider);
  const hasSavedKeyForProvider = hasStoredKey && savedProvider === provider;

  const updateProviderDraft = useCallback(
    (target: AiProvider, patch: Partial<ProviderDraft>) => {
      userEditedRef.current = true;
      setDrafts((prev) => ({
        ...prev,
        [target]: { ...prev[target], ...patch },
      }));
    },
    [],
  );

  const fetchConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ai/config', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? tRef.current('loadFailed'));
        return;
      }
      if (data.configured) {
        const fetchedProvider = data.provider as AiProvider;
        setConfigured(true);
        setSavedProvider(fetchedProvider);
        setHasStoredKey(Boolean(data.has_key));
        setHasStoredEmbeddingsKey(Boolean(data.has_embeddings_key));

        // Never overwrite fields the user already started editing while
        // the initial request was in flight.
        if (!userEditedRef.current) {
          setProvider(fetchedProvider);
          setDrafts((prev) => ({
            ...prev,
            [fetchedProvider]: {
              model: data.model ?? '',
              baseUrl: data.base_url ?? '',
              apiKey: '',
              keyEdited: false,
              geminiCustomModel:
                fetchedProvider === 'gemini' &&
                !isGeminiSuggestedModel(data.model ?? ''),
            },
          }));
          setSystemPrompt(data.system_prompt ?? '');
          setIsActive(Boolean(data.is_active));
          setAutoReplyEnabled(Boolean(data.auto_reply_enabled));
          setMaxPerConversation(data.auto_reply_max_per_conversation ?? 3);
          setHandoffAgentId(data.handoff_agent_id ?? '');
          setEmbeddingsKey('');
          setEmbeddingsKeyEdited(false);
          setClearEmbeddings(false);
        }
      }
    } catch {
      toast.error(tRef.current('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!accountId || loadedAccountIdRef.current === accountId) return;
    loadedAccountIdRef.current = accountId;
    userEditedRef.current = false;
    void fetchConfig();
    // Members populate the handoff-target picker. Best-effort — on an
    // older deployment without the endpoint the picker just shows the
    // queue option.
    void fetchAccountMembers().then(setMembers);
  }, [accountId, fetchConfig]);

  const handleProviderChange = (next: AiProvider) => {
    userEditedRef.current = true;
    setProvider(next);
    setTestFeedback(null);
    setSaveFeedback(null);
    // Do NOT clear or reset any provider's draft — switching back restores
    // everything the user typed for that provider.
  };

  // Only send a fresh non-empty key; never send '' (which could be mistaken
  // for clearing a stored key). Returning undefined lets the backend reuse
  // the saved encrypted key for the same provider + base URL.
  const keyPayload = (): string | undefined => {
    const trimmed = currentDraft.apiKey.trim();
    return trimmed ? trimmed : undefined;
  };

  // undefined = leave unchanged; null = explicitly cleared; string = set/replace.
  const embeddingsKeyPayload = (): string | null | undefined => {
    if (clearEmbeddings) return null;
    const trimmed = embeddingsKey.trim();
    if (embeddingsKeyEdited && trimmed) return trimmed;
    return undefined;
  };

  const buildBody = () => ({
    provider,
    model: currentDraft.model.trim(),
    base_url: usesBaseUrl ? currentDraft.baseUrl.trim() : null,
    api_key: keyPayload(),
    embeddings_api_key: embeddingsKeyPayload(),
    system_prompt: systemPrompt.trim() || null,
    is_active: isActive,
    auto_reply_enabled: autoReplyEnabled,
    auto_reply_max_per_conversation: maxPerConversation,
    handoff_agent_id: handoffAgentId || null,
  });

  const handleTest = async () => {
    setTestFeedback(null);
    setSaveFeedback(null);

    if (!currentDraft.model.trim()) {
      const msg = t('missingModel');
      setTestFeedback({ kind: 'error', message: msg });
      toast.error(msg);
      return;
    }
    if (usesBaseUrl && !currentDraft.baseUrl.trim()) {
      const msg = t('missingBaseUrl');
      setTestFeedback({ kind: 'error', message: msg });
      toast.error(msg);
      return;
    }
    const freshKey = keyPayload();
    if (!freshKey && !hasSavedKeyForProvider) {
      const msg = t('missingApiKey');
      setTestFeedback({ kind: 'error', message: msg });
      toast.error(msg);
      return;
    }

    setTesting(true);
    try {
      const res = await fetch('/api/ai/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          model: currentDraft.model.trim(),
          base_url: usesBaseUrl ? currentDraft.baseUrl.trim() : null,
          api_key: freshKey,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const msg = t('testSuccess');
        setTestFeedback({ kind: 'success', message: msg });
        toast.success(msg);
      } else {
        const msg = data.error ?? t('testRejected');
        setTestFeedback({ kind: 'error', message: msg });
        toast.error(msg);
      }
    } catch {
      const msg = t('testNetworkError');
      setTestFeedback({ kind: 'error', message: msg });
      toast.error(msg);
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    setTestFeedback(null);
    setSaveFeedback(null);

    if (!currentDraft.model.trim()) {
      const msg = t('missingModel');
      setSaveFeedback({ kind: 'error', message: msg });
      toast.error(msg);
      return;
    }
    if (usesBaseUrl && !currentDraft.baseUrl.trim()) {
      const msg = t('missingBaseUrl');
      setSaveFeedback({ kind: 'error', message: msg });
      toast.error(msg);
      return;
    }
    const freshKey = keyPayload();
    if (!freshKey && !hasSavedKeyForProvider) {
      const msg = t('missingApiKey');
      setSaveFeedback({ kind: 'error', message: msg });
      toast.error(msg);
      return;
    }

    setSaving(true);
    try {
      const savedTarget = provider;
      const savedModel = currentDraft.model.trim();
      const savedBaseUrl = usesBaseUrl ? currentDraft.baseUrl.trim() : '';
      const sentEmbeddingsKey = embeddingsKeyPayload();

      const res = await fetch('/api/ai/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildBody()),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        invalidateAiAccountStatus();
        // Update state in place instead of refetching with setLoading(true),
        // so the form never flashes/unmounts and other providers' unsaved
        // drafts stay completely intact.
        setConfigured(true);
        setSavedProvider(savedTarget);
        setHasStoredKey(true);
        setDrafts((prev) => ({
          ...prev,
          [savedTarget]: {
            ...prev[savedTarget],
            model: savedModel,
            baseUrl: savedBaseUrl,
            apiKey: '',
            keyEdited: false,
            geminiCustomModel:
              savedTarget === 'gemini' && !isGeminiSuggestedModel(savedModel),
          },
        }));
        if (typeof sentEmbeddingsKey === 'string') {
          setHasStoredEmbeddingsKey(true);
          setEmbeddingsKey('');
          setEmbeddingsKeyEdited(false);
          setClearEmbeddings(false);
        } else if (sentEmbeddingsKey === null) {
          setHasStoredEmbeddingsKey(false);
          setEmbeddingsKey('');
          setEmbeddingsKeyEdited(false);
          setClearEmbeddings(false);
        }

        const msg = t('saveSuccess');
        setSaveFeedback({ kind: 'success', message: msg });
        toast.success(msg);
      } else {
        const msg = data.error ?? t('saveFailed');
        setSaveFeedback({ kind: 'error', message: msg });
        toast.error(msg);
      }
    } catch {
      const msg = t('saveFailed');
      setSaveFeedback({ kind: 'error', message: msg });
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    setRemoving(true);
    setTestFeedback(null);
    setSaveFeedback(null);
    try {
      const res = await fetch('/api/ai/config', { method: 'DELETE' });
      if (res.ok) {
        invalidateAiAccountStatus();
        toast.success(t('removeSuccess'));
        setConfigured(false);
        setSavedProvider(null);
        setHasStoredKey(false);
        setDrafts(createInitialDrafts());
        setHasStoredEmbeddingsKey(false);
        setEmbeddingsKey('');
        setEmbeddingsKeyEdited(false);
        setClearEmbeddings(false);
        setIsActive(false);
        setAutoReplyEnabled(false);
        setSystemPrompt('');
        setHandoffAgentId('');
        userEditedRef.current = false;
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? t('removeFailed'));
      }
    } catch {
      toast.error(t('removeFailed'));
    } finally {
      setRemoving(false);
    }
  };

  if (loading || profileLoading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }

  const disabled = !canEdit || saving;
  const feedback = saveFeedback ?? testFeedback;

  return (
    <div>
      <SettingsPanelHead title={t('title')} description={t('description')} />

      {!canEdit && (
        <p className="mb-4 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {t('adminOnlyConfig')}
        </p>
      )}

      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Sparkles className="h-4 w-4 text-primary" /> {t('providerAndKey')}
            </CardTitle>
            <CardDescription>{t('encryptionNotice')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>{t('provider')}</Label>
                <Select
                  value={provider}
                  onValueChange={(v) => {
                    if (v) handleProviderChange(v as AiProvider);
                  }}
                  disabled={disabled}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="openai">
                      {PROVIDER_LABEL.openai}
                    </SelectItem>
                    <SelectItem value="anthropic">
                      {PROVIDER_LABEL.anthropic}
                    </SelectItem>
                    <SelectItem value="gemini">
                      {t('providerGemini')}
                    </SelectItem>
                    <SelectItem value="freellm">
                      {t('providerFreeLlm')}
                    </SelectItem>
                    {savedProvider === 'openai_compatible' && (
                      <SelectItem value="openai_compatible">
                        {t('providerOpenAiCompatible')}
                      </SelectItem>
                    )}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="ai-model">{t('model')}</Label>
                {provider === 'gemini' ? (
                  <>
                    <Select
                      value={
                        currentDraft.geminiCustomModel ||
                        !isGeminiSuggestedModel(currentDraft.model)
                          ? GEMINI_CUSTOM_MODEL
                          : currentDraft.model
                      }
                      onValueChange={(v) => {
                        if (v === GEMINI_CUSTOM_MODEL) {
                          updateProviderDraft('gemini', {
                            geminiCustomModel: true,
                          });
                        } else if (v) {
                          updateProviderDraft('gemini', {
                            geminiCustomModel: false,
                            model: v,
                          });
                        }
                      }}
                      disabled={disabled}
                    >
                      <SelectTrigger id="ai-model-select">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {AI_GEMINI_MODEL_SUGGESTIONS.map((m) => (
                          <SelectItem key={m} value={m}>
                            {m}
                          </SelectItem>
                        ))}
                        <SelectItem value={GEMINI_CUSTOM_MODEL}>
                          {t('customModelOption')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    {(currentDraft.geminiCustomModel ||
                      !isGeminiSuggestedModel(currentDraft.model)) && (
                      <Input
                        id="ai-model"
                        value={currentDraft.model}
                        onChange={(e) =>
                          updateProviderDraft('gemini', {
                            model: e.target.value,
                          })
                        }
                        placeholder={AI_PROVIDER_DEFAULT_MODEL.gemini}
                        disabled={disabled}
                      />
                    )}
                  </>
                ) : (
                  <Input
                    id="ai-model"
                    value={currentDraft.model}
                    onChange={(e) =>
                      updateProviderDraft(provider, { model: e.target.value })
                    }
                    placeholder={AI_PROVIDER_DEFAULT_MODEL[provider]}
                    disabled={disabled}
                  />
                )}
              </div>

              {usesBaseUrl && (
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="ai-base-url">{t('baseUrl')}</Label>
                  <Input
                    id="ai-base-url"
                    value={currentDraft.baseUrl}
                    onChange={(e) =>
                      updateProviderDraft(provider, { baseUrl: e.target.value })
                    }
                    placeholder={
                      provider === 'freellm'
                        ? FREELLM_DEFAULT_BASE_URL
                        : 'https://api.example.com/v1'
                    }
                    disabled={disabled}
                    autoComplete="off"
                  />
                  <p className="text-xs text-muted-foreground">
                    {provider === 'freellm'
                      ? t('freeLlmBaseUrlHint')
                      : t('baseUrlHint')}
                  </p>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="ai-key">{t('apiKey')}</Label>
              <div className="relative">
                <Input
                  id="ai-key"
                  type={showKey ? 'text' : 'password'}
                  value={currentDraft.apiKey}
                  onChange={(e) =>
                    updateProviderDraft(provider, {
                      apiKey: e.target.value,
                      keyEdited: true,
                    })
                  }
                  placeholder={
                    hasSavedKeyForProvider && !currentDraft.apiKey
                      ? t('savedKeyPlaceholder')
                      : KEY_PLACEHOLDER[provider]
                  }
                  disabled={disabled}
                  autoComplete="new-password"
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((s) => !s)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  tabIndex={-1}
                  aria-label={showKey ? 'Hide API key' : 'Show API key'}
                >
                  {showKey ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
              {hasSavedKeyForProvider && (
                <p className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                  {t('savedKeyNotice')}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                onClick={handleTest}
                disabled={disabled || testing}
              >
                {testing ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="mr-2 h-4 w-4" />
                )}
                {t('testKey')}
              </Button>
              <Button
                type="button"
                onClick={handleSave}
                disabled={disabled || testing}
              >
                {saving ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Save className="mr-2 h-4 w-4" />
                )}
                {t('save')}
              </Button>
            </div>

            {feedback && (
              <div
                role={feedback.kind === 'error' ? 'alert' : 'status'}
                className={
                  feedback.kind === 'success'
                    ? 'flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300'
                    : 'flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive'
                }
              >
                {feedback.kind === 'success' ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0" />
                )}
                <span>{feedback.message}</span>
              </div>
            )}

            <div className="space-y-2 border-t border-border pt-4">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="ai-embeddings-key">
                  {t('embeddingsKey')}{' '}
                  <span className="font-normal text-muted-foreground">
                    {t('optionalSemanticSearch')}
                  </span>
                </Label>
                {hasStoredEmbeddingsKey && !clearEmbeddings && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      userEditedRef.current = true;
                      setEmbeddingsKey('');
                      setEmbeddingsKeyEdited(true);
                      setClearEmbeddings(true);
                    }}
                    disabled={disabled}
                    className="h-auto px-2 py-0.5 text-xs text-muted-foreground hover:text-destructive"
                  >
                    {t('clearEmbeddingsKey')}
                  </Button>
                )}
              </div>
              <Input
                id="ai-embeddings-key"
                type="password"
                value={embeddingsKey}
                onChange={(e) => {
                  userEditedRef.current = true;
                  setEmbeddingsKey(e.target.value);
                  setEmbeddingsKeyEdited(true);
                  setClearEmbeddings(false);
                }}
                placeholder={
                  hasStoredEmbeddingsKey && !clearEmbeddings && !embeddingsKey
                    ? t('savedKeyPlaceholder')
                    : 'sk-... (OpenAI)'
                }
                disabled={disabled}
                autoComplete="new-password"
              />
              {hasStoredEmbeddingsKey && !clearEmbeddings && (
                <p className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                  {t('savedEmbeddingsNotice')}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {t('embeddingsHint', {
                  sameKeyText: provider === 'openai' ? t('sameKeyText') : '',
                })}
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('behaviour')}</CardTitle>
            <CardDescription>{t('behaviourDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="ai-prompt">{t('businessContext')}</Label>
              <Textarea
                id="ai-prompt"
                value={systemPrompt}
                onChange={(e) => {
                  userEditedRef.current = true;
                  setSystemPrompt(e.target.value);
                }}
                placeholder={t('promptPlaceholder')}
                rows={5}
                disabled={disabled}
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t('enableAssistant')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t('enableAssistantDesc')}
                </p>
              </div>
              <Switch
                checked={isActive}
                onCheckedChange={(v) => {
                  userEditedRef.current = true;
                  setIsActive(v);
                }}
                disabled={disabled}
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t('autoReply')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t('autoReplyDesc')}
                </p>
              </div>
              <Switch
                checked={autoReplyEnabled}
                onCheckedChange={(v) => {
                  userEditedRef.current = true;
                  setAutoReplyEnabled(v);
                }}
                disabled={disabled || !isActive}
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="ai-max">{t('maxAutoReplies')}</Label>
                <p className="text-xs text-muted-foreground">
                  {t('maxAutoRepliesDesc')}
                </p>
              </div>
              <Input
                id="ai-max"
                type="number"
                min={1}
                max={20}
                value={maxPerConversation}
                onChange={(e) => {
                  userEditedRef.current = true;
                  setMaxPerConversation(
                    Math.min(20, Math.max(1, Number(e.target.value) || 1)),
                  );
                }}
                disabled={disabled || !autoReplyEnabled}
                className="w-20"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="ai-handoff">{t('handoffTo')}</Label>
              <p className="text-xs text-muted-foreground">
                {t('handoffToDesc')}
              </p>
              <Select
                value={handoffAgentId || HANDOFF_QUEUE}
                onValueChange={(v) => {
                  userEditedRef.current = true;
                  setHandoffAgentId(!v || v === HANDOFF_QUEUE ? '' : v);
                }}
                disabled={disabled || !autoReplyEnabled}
              >
                <SelectTrigger id="ai-handoff">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={HANDOFF_QUEUE}>
                    {t('handoffQueue')}
                  </SelectItem>
                  {members.map((m) => (
                    <SelectItem key={m.user_id} value={m.user_id}>
                      {memberLabel(m)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>

        <AiKnowledgeCard
          accountId={accountId}
          canEdit={canEdit}
          hasEmbeddingsKey={
            clearEmbeddings
              ? false
              : embeddingsKeyEdited && embeddingsKey.trim().length > 0
                ? true
                : hasStoredEmbeddingsKey
          }
        />

        <div className="flex items-center justify-between">
          {configured ? (
            <Button
              type="button"
              variant="ghost"
              onClick={handleRemove}
              disabled={!canEdit || removing}
              className="text-destructive hover:text-destructive"
            >
              {removing ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="mr-2 h-4 w-4" />
              )}
              {t('remove')}
            </Button>
          ) : (
            <span />
          )}

          <Button
            type="button"
            onClick={handleSave}
            disabled={disabled || testing}
          >
            {saving ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Save className="mr-2 h-4 w-4" />
            )}
            {t('save')}
          </Button>
        </div>
      </div>
    </div>
  );
}
