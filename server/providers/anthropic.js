import { requestJSON } from "./http.js";
import { ProviderError } from "./errors.js";

export function createAnthropicProvider(config, { fetchImpl = globalThis.fetch } = {}) {
  return {
    id: config.id,
    label: config.label,
    models: config.models,
    defaultModel: config.defaultModel,
    async complete({ model, system, messages, maxTokens }) {
      const data = await requestJSON(`${config.baseUrl}/messages`, {
        provider: "Anthropic",
        timeoutMs: config.timeoutMs,
        fetchImpl,
        headers: {
          "x-api-key": config.apiKey,
          "anthropic-version": "2023-06-01"
        },
        body: {
          model,
          max_tokens: maxTokens,
          system,
          messages: messages.map(message => ({
            role: message.role === "assistant" ? "assistant" : "user",
            content: message.content
          }))
        }
      });

      const text = Array.isArray(data?.content)
        ? data.content
          .filter(part => part?.type === "text" && typeof part.text === "string")
          .map(part => part.text)
          .join("")
        : "";

      if (!text.trim()) {
        throw new ProviderError(
          "provider_response",
          "The Anthropic API returned an empty message."
        );
      }
      return { text, usage: data?.usage ?? null };
    }
  };
}
