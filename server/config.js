function splitList(value) {
  return String(value ?? "")
    .split(",")
    .map(item => item.trim())
    .filter(Boolean);
}

function integer(value, fallback, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, parsed));
}

function boolean(value, fallback = false) {
  if (value === undefined) return fallback;
  return /^(1|true|yes|on)$/i.test(String(value));
}

export const PROVIDER_DEFINITIONS = [
  {
    id: "openai",
    label: "OpenAI",
    kind: "openai",
    keyEnv: "OPENAI_API_KEY",
    baseUrlEnv: "OPENAI_BASE_URL",
    defaultBaseUrl: "https://api.openai.com/v1",
    modelsEnv: "OPENAI_MODELS",
    defaultModelEnv: "OPENAI_DEFAULT_MODEL",
    defaultModels: ["gpt-4.1-mini"]
  },
  {
    id: "anthropic",
    label: "Anthropic",
    kind: "anthropic",
    keyEnv: "ANTHROPIC_API_KEY",
    baseUrlEnv: "ANTHROPIC_BASE_URL",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    modelsEnv: "ANTHROPIC_MODELS",
    defaultModelEnv: "ANTHROPIC_DEFAULT_MODEL",
    defaultModels: ["claude-sonnet-4-5"]
  },
  {
    id: "google",
    label: "Google",
    kind: "google",
    keyEnv: "GOOGLE_API_KEY",
    baseUrlEnv: "GOOGLE_BASE_URL",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    modelsEnv: "GOOGLE_MODELS",
    defaultModelEnv: "GOOGLE_DEFAULT_MODEL",
    defaultModels: ["gemini-2.5-flash"]
  }
];

export function loadConfig(env = process.env) {
  const providers = [];

  for (const definition of PROVIDER_DEFINITIONS) {
    const apiKey = String(env[definition.keyEnv] ?? "").trim();
    if (!apiKey) continue;

    const configuredModels = splitList(env[definition.modelsEnv]);
    const models = [...new Set(configuredModels.length ? configuredModels : definition.defaultModels)];
    const requestedDefault = String(env[definition.defaultModelEnv] ?? "").trim();
    const defaultModel = requestedDefault || models[0];
    if (!models.includes(defaultModel)) models.unshift(defaultModel);

    providers.push({
      id: definition.id,
      label: definition.label,
      kind: definition.kind,
      apiKey,
      baseUrl: String(env[definition.baseUrlEnv] ?? definition.defaultBaseUrl).replace(/\/+$/, ""),
      models,
      defaultModel
    });
  }

  const requestedDefaultProvider = String(env.DEFAULT_PROVIDER ?? "").trim();
  const defaultProvider = providers.some(provider => provider.id === requestedDefaultProvider)
    ? requestedDefaultProvider
    : (providers[0]?.id ?? null);

  return {
    port: integer(env.PORT, 8787, 1, 65535),
    host: String(env.HOST ?? "0.0.0.0"),
    providers,
    defaultProvider,
    publicProviders: providers.map(provider => ({
      id: provider.id,
      name: provider.label,
      models: provider.models,
      defaultModel: provider.defaultModel
    })),
    allowedOrigins: splitList(
      env.ALLOWED_ORIGINS ??
      "http://localhost:8787,http://127.0.0.1:8787,https://jasoncoker010101-cmd.github.io"
    ),
    trustProxy: boolean(env.TRUST_PROXY, false),
    queryExpansion: boolean(env.QUERY_EXPANSION, true),
    providerTimeoutMs: integer(env.PROVIDER_TIMEOUT_MS, 45000, 5000, 120000),
    maxAnswerTokens: integer(env.MAX_ANSWER_TOKENS, 1200, 128, 4000),
    maxExpansionTokens: integer(env.MAX_EXPANSION_TOKENS, 300, 64, 1000),
    maxMessageLength: integer(env.MAX_MESSAGE_LENGTH, 2000, 100, 4000),
    maxMessages: integer(env.MAX_MESSAGES, 12, 2, 30),
    maxBodyBytes: integer(env.MAX_BODY_BYTES, 100_000, 10_000, 500_000),
    maxImportBytes: integer(env.MAX_IMPORT_BYTES, 50 * 1024 * 1024, 1024 * 1024, 200 * 1024 * 1024),
    maxImportFiles: integer(env.MAX_IMPORT_FILES, 250, 1, 2000),
    maxImportChapters: integer(env.MAX_IMPORT_CHAPTERS, 2000, 1, 10000),
    maxImportDecompressedBytes: integer(
      env.MAX_IMPORT_DECOMPRESSED_BYTES,
      160 * 1024 * 1024,
      1024 * 1024,
      1024 * 1024 * 1024
    ),
    importPreviewTtlMs: integer(env.IMPORT_PREVIEW_TTL_MS, 30 * 60 * 1000, 60_000, 24 * 60 * 60 * 1000),
    importToken: String(env.IMPORT_TOKEN ?? "").trim(),
    importAllowLocal: boolean(env.IMPORT_ALLOW_LOCAL, true),
    rateLimitWindowMs: integer(env.RATE_LIMIT_WINDOW_MS, 600_000, 10_000, 3_600_000),
    rateLimitRequests: integer(env.RATE_LIMIT_REQUESTS, 20, 1, 1000),
    dailyChatLimit: integer(env.DAILY_CHAT_LIMIT, 500, 0, 100_000),
    corpusReloadMs: integer(env.CORPUS_RELOAD_MS, 15000, 0, 3_600_000),
    logRequests: boolean(env.LOG_REQUESTS, false)
  };
}
