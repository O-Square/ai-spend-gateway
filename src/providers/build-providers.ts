import type { Env } from '../config/env.js';
import { AnthropicProvider } from './anthropic.provider.js';
import { FakeProvider } from './fake.provider.js';
import { OpenAICompatibleProvider } from './openai-compatible.provider.js';
import type { ChatProvider } from './provider.js';

/**
 * One provider per configured key. The two fakes are always there: they cost
 * nothing, and a model only reaches them if the catalog lists it.
 */
export function buildProviders(env: Env): ChatProvider[] {
  const providers: ChatProvider[] = [
    new FakeProvider('fake', { chunkDelayMs: 20 }),
    new FakeProvider('fake-backup', { chunkDelayMs: 20 }),
  ];
  if (env.OPENAI_API_KEY) {
    providers.push(
      new OpenAICompatibleProvider({
        name: 'openai',
        baseUrl: env.OPENAI_BASE_URL,
        headers: { authorization: `Bearer ${env.OPENAI_API_KEY}` },
        requestStreamUsage: true,
      }),
    );
  }
  if (env.AZURE_OPENAI_API_KEY && env.AZURE_OPENAI_BASE_URL) {
    providers.push(
      new OpenAICompatibleProvider({
        name: 'azure',
        baseUrl: env.AZURE_OPENAI_BASE_URL,
        headers: { 'api-key': env.AZURE_OPENAI_API_KEY },
        requestStreamUsage: true,
      }),
    );
  }
  if (env.MISTRAL_API_KEY) {
    providers.push(
      new OpenAICompatibleProvider({
        name: 'mistral',
        baseUrl: env.MISTRAL_BASE_URL,
        headers: { authorization: `Bearer ${env.MISTRAL_API_KEY}` },
        // Mistral sends usage in the last chunk without being asked.
        requestStreamUsage: false,
        legacyMaxTokens: true,
      }),
    );
  }
  if (env.ANTHROPIC_API_KEY) {
    providers.push(
      new AnthropicProvider({
        apiKey: env.ANTHROPIC_API_KEY,
        baseUrl: env.ANTHROPIC_BASE_URL,
      }),
    );
  }
  return providers;
}
