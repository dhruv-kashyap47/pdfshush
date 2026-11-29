import { describe, expect, it } from 'vitest';
import { managedAiConfig } from '../src/ai/config.js';
import type { Env } from '../src/env.js';

const openCode = { AI_MANAGED_API_KEY: 'oc_sk_test' } as Partial<Env>;
const openRouter = { AI_MANAGED_OPENROUTER_API_KEY: 'sk-or-test' } as Partial<Env>;

describe('managed AI target chains', () => {
  it('stays off without any key', () => {
    expect(managedAiConfig({} as Env)).toBeUndefined();
  });

  it('builds the Go and OpenCode free chains without an OpenRouter key', () => {
    const config = managedAiConfig(openCode as Env)!;

    expect(config.chat.map((target) => [target.label, target.model, target.baseUrl])).toEqual([
      ['opencode-go', 'beam-free', 'https://opencode.ai/inference/go/openai/v1'],
      ['opencode-free', 'beam-free', 'https://opencode.ai/inference/openai/v1'],
    ]);
    expect(config.tools.map((target) => [target.label, target.model])).toEqual([
      ['opencode-go', 'deepseek-v4.1-flash'],
      ['opencode-free', 'deepseek-v4.1-flash-free'],
    ]);
  });

  it('puts OpenRouter first, then the OpenCode legs', () => {
    const config = managedAiConfig({ ...openCode, ...openRouter } as Env)!;

    expect(config.chat.map((target) => [target.label, target.model])).toEqual([
      ['openrouter', 'openrouter/free'],
      ['opencode-go', 'beam-free'],
      ['opencode-free', 'beam-free'],
    ]);
    expect(config.tools.map((target) => target.label)).toEqual([
      'openrouter',
      'opencode-go',
      'opencode-free',
    ]);
  });

  it('works with only an OpenRouter key', () => {
    const config = managedAiConfig(openRouter as Env)!;
    expect(config.chat).toHaveLength(1);
    expect(config.chat[0]).toMatchObject({
      label: 'openrouter',
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
    });
    expect(config.tools).toHaveLength(1);
  });

  it('accepts the old fallback key name as an alias', () => {
    const config = managedAiConfig({ AI_MANAGED_FALLBACK_API_KEY: 'sk-or-old' } as Env)!;
    expect(config.chat[0]).toMatchObject({ label: 'openrouter', apiKey: 'sk-or-old' });
  });

  it('honours off for the free attempt', () => {
    const config = managedAiConfig({
      ...openCode,
      AI_MANAGED_FREE_CHAT_MODEL: 'off',
      AI_MANAGED_FREE_TOOLS_MODEL: 'off',
    } as Env)!;

    expect(config.chat).toHaveLength(1);
    expect(config.tools).toHaveLength(1);
  });

  it('treats an explicit empty free model as disabled', () => {
    const config = managedAiConfig({
      ...openCode,
      AI_MANAGED_FREE_CHAT_MODEL: '',
      AI_MANAGED_FREE_TOOLS_MODEL: '  Off  ',
    } as Env)!;

    expect(config.chat).toHaveLength(1);
    expect(config.tools).toHaveLength(1);
  });
});
