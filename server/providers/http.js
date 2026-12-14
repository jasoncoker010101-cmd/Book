import { ProviderError, providerErrorFromStatus } from "./errors.js";

/**
 * One HTTP entry point for every provider. It never logs headers, bodies, or
 * keys, and it translates upstream failures into safe, user-facing errors.
 */
export async function requestJSON(url, {
  headers = {},
  body,
  timeoutMs = 45000,
  fetchImpl = globalThis.fetch,
  provider = "AI"
} = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;

  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...headers
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new ProviderError(
        "provider_timeout",
        `The ${provider} API timed out. Try again.`
      );
    }
    throw new ProviderError(
      "provider_network",
      `The server could not reach the ${provider} API.`
    );
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  const raw = await response.text();
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    throw providerErrorFromStatus(response.status);
  }
  if (!data || typeof data !== "object") {
    throw new ProviderError(
      "provider_response",
      `The ${provider} API returned an unreadable response.`
    );
  }
  return data;
}

export function textParts(parts) {
  if (!Array.isArray(parts)) return "";
  return parts
    .map(part => {
      if (typeof part === "string") return part;
      if (part && typeof part.text === "string" && !part.thought) return part.text;
      return "";
    })
    .filter(Boolean)
    .join("");
}
