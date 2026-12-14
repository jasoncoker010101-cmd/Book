import { requestJSON } from "./http.js";
import { ProviderError } from "./errors.js";

export function createOpenAIProvider(config, { fetchImpl = globalThis.fetch } = {}) {
  return {
    id: config.id,
    label: config.label,
    models: config.models,
    defaultModel: config.defaultModel,
    async complete({ model, system, messages, maxTokens }) {
      const data = await requestJSON(`${config.baseUrl}/chat/completions`, {
        provider: "OpenAI",
        timeoutMs: config.timeoutMs,
        fetchImpl,
        headers: {
          authorization: `Bearer ${config.apiKey}`
        },
        body: {
          model,
          max_tokens: maxTokens,
          messages: [
            { role: "system", content: system },
            ...messages.map(message => ({
              role: message.role,
              content: message.content
            }))
          ]
        }
      });

      const content = data?.choices?.[0]?.message?.content;
      let text = "";
      if (typeof content === "string") text = content;
      else if (Array.isArray(content)) {
        text = content
          .map(part => (typeof part?.text === "string" ? part.text : ""))
          .join("");
      }

      if (!text.trim()) {
        throw new ProviderError(
          "provider_response",
          "The OpenAI API returned an empty message."
        );
      }
      return { text, usage: data?.usage ?? null };
    }
  };
}
