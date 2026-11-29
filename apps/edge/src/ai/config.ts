/**
 * Managed AI configuration.
 *
 * OpenRouter is the primary and the deployment's reliability path. OpenCode Go
 * is the second attempt because the Go subscription is useful when it works,
 * and the OpenCode free route is the third. Both OpenCode legs may answer 403
 * for non-OpenCode clients; the chain moves on.
 *
 * Tool-less turns use Beam Free. The document surfaces (chat, summarize, edit,
 * redact) all use the tool-capable chain, because reading a PDF requires tools.
 * Their OpenCode attempts therefore use DeepSeek V4.1 Flash. Every target is
 * still OpenAI Chat Completions, which is why the managed-only `custom` provider
 * is enough for the OpenCode legs.
 *
 * Model ids are the API ids (`beam-free`), not OpenCode's client prefix
 * (`opencode-go/beam-free`).
 */

import type { AiProviderId } from '@pdfshush/ai-provider';
import type { Env } from '../env.js';

export type ManagedAiFeature = 'chat' | 'summarize' | 'edit' | 'redact';

export interface ManagedAiTarget {
  /** Short, stable name for logs and the meta event. */
  label: 'opencode-go' | 'opencode-free' | 'openrouter';
  apiKey: string;
  model: string;
  provider: AiProviderId;
  /** OpenAI-compatible root; the protocol appends `/chat/completions`. */
  baseUrl: string;
}

export interface ManagedAiConfig {
  /** Ordered attempts for chat and summarize. */
  chat: ManagedAiTarget[];
  /** Ordered attempts for edit and redact, where tool calling must work. */
  tools: ManagedAiTarget[];
  maxOutputTokens: number;
}

const MIN_OUTPUT_TOKENS = 256;
const MAX_OUTPUT_TOKENS = 8_192;

const DEFAULT_GO_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';
const DEFAULT_FREE_BASE_URL = 'https://opencode.ai/inference/openai/v1';
const DEFAULT_FALLBACK_BASE_URL = 'https://openrouter.ai/api/v1';

const DEFAULT_CHAT_MODEL = 'beam-free';
const DEFAULT_TOOLS_MODEL = 'deepseek-v4.1-flash';
const DEFAULT_FREE_CHAT_MODEL = 'beam-free';
const DEFAULT_FREE_TOOLS_MODEL = 'deepseek-v4.1-flash-free';
const DEFAULT_FALLBACK_MODEL = 'openrouter/free';

/**
 * `undefined` means "not configured, use the default"; an explicit empty value
 * or `off` (case-insensitive) removes the optional attempt.
 */
function optionalModel(value: string | undefined, fallback: string): string | undefined {
  if (value === undefined) return fallback;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'off') return undefined;
  return trimmed;
}

function outputCap(value: string | undefined): number {
  const requested = Number.parseInt(value ?? '', 10);
  return Number.isFinite(requested)
    ? Math.min(Math.max(requested, MIN_OUTPUT_TOKENS), MAX_OUTPUT_TOKENS)
    : 4_096;
}

function target(
  label: ManagedAiTarget['label'],
  apiKey: string,
  model: string,
  baseUrl: string,
  provider: AiProviderId,
): ManagedAiTarget {
  return { label, apiKey, model, provider, baseUrl };
}

/**
 * Present when either an OpenRouter key or an OpenCode key resolves.
 * OpenRouter is tried first; OpenCode is optional behind it.
 */
export function managedAiConfig(env: Env): ManagedAiConfig | undefined {
  const openRouterKey =
    env.AI_MANAGED_OPENROUTER_API_KEY?.trim() || env.AI_MANAGED_FALLBACK_API_KEY?.trim();
  const opencodeKey = env.AI_MANAGED_API_KEY?.trim();
  if (!openRouterKey && !opencodeKey) return undefined;

  const goBaseUrl = env.AI_MANAGED_GO_BASE_URL?.trim() || DEFAULT_GO_BASE_URL;
  const freeBaseUrl = env.AI_MANAGED_FREE_BASE_URL?.trim() || DEFAULT_FREE_BASE_URL;
  const openRouterBaseUrl =
    env.AI_MANAGED_FALLBACK_BASE_URL?.trim() || DEFAULT_FALLBACK_BASE_URL;

  const chat: ManagedAiTarget[] = [];
  const tools: ManagedAiTarget[] = [];

  if (openRouterKey) {
    const openRouterModel = env.AI_MANAGED_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK_MODEL;
    chat.push(
      target('openrouter', openRouterKey, openRouterModel, openRouterBaseUrl, 'openrouter'),
    );
    tools.push(
      target('openrouter', openRouterKey, openRouterModel, openRouterBaseUrl, 'openrouter'),
    );
  }

  if (opencodeKey) {
    const chatModel = env.AI_MANAGED_CHAT_MODEL?.trim() || DEFAULT_CHAT_MODEL;
    const toolsModel = env.AI_MANAGED_TOOLS_MODEL?.trim() || DEFAULT_TOOLS_MODEL;
    const freeChatModel = optionalModel(env.AI_MANAGED_FREE_CHAT_MODEL, DEFAULT_FREE_CHAT_MODEL);
    const freeToolsModel = optionalModel(env.AI_MANAGED_FREE_TOOLS_MODEL, DEFAULT_FREE_TOOLS_MODEL);

    chat.push(target('opencode-go', opencodeKey, chatModel, goBaseUrl, 'custom'));
    tools.push(target('opencode-go', opencodeKey, toolsModel, goBaseUrl, 'custom'));

    if (freeChatModel) {
      chat.push(target('opencode-free', opencodeKey, freeChatModel, freeBaseUrl, 'custom'));
    }
    if (freeToolsModel) {
      tools.push(target('opencode-free', opencodeKey, freeToolsModel, freeBaseUrl, 'custom'));
    }
  }

  return { chat, tools, maxOutputTokens: outputCap(env.AI_MANAGED_MAX_OUTPUT_TOKENS) };
}
