import { requestJSON, textParts } from "./http.js";
import { ProviderError } from "./errors.js";

export function createGoogleProvider(config, { fetchImpl = globalThis.fetch } = {}) {
  return {
    id: config.id,
    label: config.label,
    models: config.models,
    defaultModel: config.defaultModel,
    async complete({ model, system, messages, maxTokens }) {
      const url = `${config.baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
      const data = await requestJSON(url, {
        provider: "Google",
        timeoutMs: config.timeoutMs,
        fetchImpl,
        headers: {
          "x-goog-api-key": config.apiKey
        },
        body: {
          systemInstruction: {
            parts: [{ text: system }]
          },
          contents: messages.map(message => ({
            role: message.role === "assistant" ? "model" : "user",
            parts: [{ text: message.content }]
          })),
          generationConfig: {
            maxOutputTokens: maxTokens,
            temperature: 0.2
          }
        }
      });

      const candidate = data?.candidates?.[0];
      const text = textParts(candidate?.content?.parts);
      if (!text.trim()) {
        const blocked = candidate?.finishReason && candidate.finishReason !== "STOP";
        throw new ProviderError(
          "provider_response",
          blocked
            ? "The Google API stopped before producing an answer."
            : "The Google API returned an empty message."
        );
      }
      return { text, usage: data?.usageMetadata ?? null };
    }
  };
}
