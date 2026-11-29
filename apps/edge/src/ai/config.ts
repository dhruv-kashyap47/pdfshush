/**
 * Managed AI configuration.
 *
 * The deployment-owned assistant runs on OpenCode, not OpenRouter:
 *
 *   1. OpenCode Go (`/inference/go`) with the workspace's Go subscription.
 *   2. The OpenCode free route (`/inference`), which may answer 403 for
 *      non-OpenCode clients; it is kept as the second attempt because the
 *      deployment explicitly wants it tried.
 *   3. OpenRouter's free-model router, when a fallback key is configured.
 *
 * Chat/summarize use Beam Free. Edit and redact depend on tool calling, so they
 * use DeepSeek V4.1 Flash instead, with the free DeepSeek variant as the second
 * attempt. Every target is still OpenAI Chat Completions, which is why the
 * managed-only `custom` provider is enough; no new provider adapter is needed.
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

/** `off` (or an empty value) removes an optional attempt; anything else wins. */
function optionalModel(value: string | undefined, fallback: string): string | undefined {
  const trimmed = value?.trim();
  if (trimmed === 'off') return undefined;
  return trimmed || fallback;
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
 * Present only when an OpenCode key resolves. OpenRouter alone is not enough:
 * the primary is the Go subscription, and the fallback is optional.
 */
export function managedAiConfig(env: Env): ManagedAiConfig | undefined {
  const opencodeKey = env.AI_MANAGED_API_KEY?.trim();
  if (!opencodeKey) return undefined;

  const goBaseUrl = env.AI_MANAGED_GO_BASE_URL?.trim() || DEFAULT_GO_BASE_URL;
  const freeBaseUrl = env.AI_MANAGED_FREE_BASE_URL?.trim() || DEFAULT_FREE_BASE_URL;
  const fallbackBaseUrl =
    env.AI_MANAGED_FALLBACK_BASE_URL?.trim() || DEFAULT_FALLBACK_BASE_URL;

  const chatModel = env.AI_MANAGED_CHAT_MODEL?.trim() || DEFAULT_CHAT_MODEL;
  const toolsModel = env.AI_MANAGED_TOOLS_MODEL?.trim() || DEFAULT_TOOLS_MODEL;
  const freeChatModel = optionalModel(env.AI_MANAGED_FREE_CHAT_MODEL, DEFAULT_FREE_CHAT_MODEL);
  const freeToolsModel = optionalModel(env.AI_MANAGED_FREE_TOOLS_MODEL, DEFAULT_FREE_TOOLS_MODEL);

  const chat: ManagedAiTarget[] = [
    target('opencode-go', opencodeKey, chatModel, goBaseUrl, 'custom'),
  ];
  const tools: ManagedAiTarget[] = [
    target('opencode-go', opencodeKey, toolsModel, goBaseUrl, 'custom'),
  ];

  if (freeChatModel) {
    chat.push(target('opencode-free', opencodeKey, freeChatModel, freeBaseUrl, 'custom'));
  }
  if (freeToolsModel) {
    tools.push(target('opencode-free', opencodeKey, freeToolsModel, freeBaseUrl, 'custom'));
  }

  const fallbackKey = env.AI_MANAGED_FALLBACK_API_KEY?.trim();
  if (fallbackKey) {
    const fallbackModel = env.AI_MANAGED_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK_MODEL;
    chat.push(target('openrouter', fallbackKey, fallbackModel, fallbackBaseUrl, 'openrouter'));
    tools.push(target('openrouter', fallbackKey, fallbackModel, fallbackBaseUrl, 'openrouter'));
  }

  return { chat, tools, maxOutputTokens: outputCap(env.AI_MANAGED_MAX_OUTPUT_TOKENS) };
}
