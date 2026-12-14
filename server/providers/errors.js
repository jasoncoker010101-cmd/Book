export class ProviderError extends Error {
  constructor(code, message, { upstreamStatus = null } = {}) {
    super(message);
    this.name = "ProviderError";
    this.code = code;
    this.upstreamStatus = upstreamStatus;
  }
}

export function providerErrorFromStatus(status) {
  if (status === 401 || status === 403) {
    return new ProviderError(
      "provider_auth",
      "The AI provider rejected the server's API key or permissions.",
      { upstreamStatus: status }
    );
  }
  if (status === 404) {
    return new ProviderError(
      "provider_model",
      "The AI provider could not find that model or endpoint.",
      { upstreamStatus: status }
    );
  }
  if (status === 429) {
    return new ProviderError(
      "provider_rate_limit",
      "The AI provider is rate limiting requests. Try again shortly.",
      { upstreamStatus: status }
    );
  }
  if (status === 400 || status === 422) {
    return new ProviderError(
      "provider_request",
      "The AI provider rejected the request. Check the selected model.",
      { upstreamStatus: status }
    );
  }
  return new ProviderError(
    "provider_unavailable",
    "The AI provider is not responding right now.",
    { upstreamStatus: status }
  );
}

export function httpStatusForProviderError(error) {
  if (!(error instanceof ProviderError)) return 502;
  if (error.code === "provider_rate_limit") return 429;
  if (error.code === "provider_timeout") return 504;
  return 502;
}

export function publicProviderMessage(error) {
  if (error instanceof ProviderError) return error.message;
  return "The AI provider request failed.";
}
