import type { AgentMessage, AgentToolDef } from '@pdfshush/ai-agent'
import { withOutputCapFallback } from './output-cap'
import { streamAnthropic } from './protocols/anthropic'
import { streamGemini } from './protocols/gemini'
import { streamOpenAiCompatible } from './protocols/openai-compatible'
import type { StreamCallbacks } from './protocols/shared'
import { getProviderAdapter, type AiProtocol } from './registry'
import type { AiProviderConfig, AiProviderId } from './types'

export { streamAnthropic } from './protocols/anthropic'
export { streamGemini } from './protocols/gemini'
export { streamOpenAiCompatible } from './protocols/openai-compatible'
export { AiCreditsError, sseLines } from './protocols/shared'
export type { StreamCallbacks } from './protocols/shared'

/** Per-call request shaping that outranks the endpoint defaults. */
export interface StreamRequestOptions {
  /**
   * Extra body fields for this request only, merged after the endpoint's own
   * `bodyExtras`. The managed gateway uses it to pass OpenRouter's `models`
   * fallback list without teaching the provider registry about one deployment's
   * policy.
   */
  bodyExtras?: Record<string, unknown> | undefined
}

/** route a streaming, tool-calling-capable turn by provider id */
export async function streamForProvider(
  provider: AiProviderId,
  config: AiProviderConfig,
  system: string,
  messages: AgentMessage[],
  tools: AgentToolDef[],
  maxTokens: number,
  cb: StreamCallbacks,
  request: StreamRequestOptions = {},
): Promise<void> {
  const endpoint = getProviderAdapter(provider).resolveEndpoint(config)
  const { baseUrl } = endpoint
  if (endpoint.model) config = { ...config, model: endpoint.model }
  // A model the user declared a ceiling for outranks the caller's budget; the
  // endpoint's own 400 would otherwise cost a billed round trip.
  const cap = endpoint.maxTokens !== undefined ? Math.min(maxTokens, endpoint.maxTokens) : maxTokens
  const protocol: AiProtocol = endpoint.protocol
  /**
   * The output-cap retry may only run before the first visible token. Track it
   * here so the shared wrapper never duplicates a turn that already streamed
   * text or a tool call.
   */
  let emitted = false
  const tracked: StreamCallbacks = {
    ...cb,
    onDelta(text) {
      emitted = true
      cb.onDelta(text)
    },
    onReasoningDelta(text) {
      emitted = true
      cb.onReasoningDelta?.(text)
    },
    onToolCall(call) {
      emitted = true
      cb.onToolCall(call)
    },
  }
  const bodyExtras =
    endpoint.bodyExtras || request.bodyExtras
      ? { ...endpoint.bodyExtras, ...request.bodyExtras }
      : undefined
  return withOutputCapFallback(
    baseUrl,
    config.model,
    cap,
    (tokens) => {
      switch (protocol) {
        case 'anthropic':
          return streamAnthropic(config, system, messages, tools, tokens, tracked, baseUrl, {
            headers: endpoint.headers,
            idleTimeoutMs: endpoint.idleTimeoutMs,
          })
        case 'gemini':
          return streamGemini(config, system, messages, tools, tokens, tracked, baseUrl, {
            omitTemperature: endpoint.omitTemperature,
            headers: endpoint.headers,
            idleTimeoutMs: endpoint.idleTimeoutMs,
          })
        case 'openai-compatible':
          return streamOpenAiCompatible(baseUrl, config, system, messages, tools, tokens, tracked, {
            omitTemperature: endpoint.omitTemperature,
            useMaxCompletionTokens: endpoint.useMaxCompletionTokens,
            ...(bodyExtras ? { bodyExtras } : {}),
            echoReasoning: endpoint.echoReasoning,
            headers: endpoint.headers,
            idleTimeoutMs: endpoint.idleTimeoutMs,
          })
      }
    },
    { hasOutput: () => emitted },
  )
}
