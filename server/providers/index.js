import { createOpenAIProvider } from "./openai.js";
import { createAnthropicProvider } from "./anthropic.js";
import { createGoogleProvider } from "./google.js";

const ADAPTERS = new Map([
  ["openai", createOpenAIProvider],
  ["anthropic", createAnthropicProvider],
  ["google", createGoogleProvider]
]);

/**
 * Add a new provider by implementing the same `complete` contract and adding
 * its id here. The HTTP route, settings UI, and retrieval layer do not need to
 * change.
 */
export function buildProviders(config, { fetchImpl = globalThis.fetch } = {}) {
  const providers = new Map();

  for (const providerConfig of config.providers) {
    const create = ADAPTERS.get(providerConfig.kind);
    if (!create) continue;
    const provider = create(
      {
        ...providerConfig,
        timeoutMs: config.providerTimeoutMs
      },
      { fetchImpl }
    );
    providers.set(provider.id, provider);
  }

  return providers;
}
