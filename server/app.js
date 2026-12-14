import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { loadLibrary } from "./library.js";
import { anchorContext, detectChronologicalIntent, searchIndex } from "./retrieval.js";
import {
  expandQueries,
  generateGroundedAnswer
} from "./answer.js";
import {
  httpStatusForProviderError,
  publicProviderMessage
} from "./providers/errors.js";
import { ImportError } from "./importers/detect.js";
import { createImporterService } from "./importers/service.js";

const VERSION = "2.0.0";

const MIME_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".woff2", "font/woff2"],
  [".ico", "image/x-icon"]
]);

const PUBLIC_ROOT_FILES = new Set([
  "/index.html",
  "/book.html",
  "/reader.html",
  "/import.html",
  "/favicon.svg"
]);
const PUBLIC_PREFIXES = ["/assets/", "/shared/", "/novels/"];
const STATIC_EXTENSIONS = new Set(MIME_TYPES.keys());

class HTTPError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.name = "HTTPError";
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function createLibraryStore(rootDirectory, ttlMs) {
  let value = null;
  let error = null;
  let loadedAt = 0;
  let loading = null;

  async function load() {
    loading = loadLibrary(rootDirectory)
      .then(library => {
        value = library;
        error = null;
        loadedAt = Date.now();
        return library;
      })
      .catch(cause => {
        error = cause;
        if (!value) throw cause;
        return value;
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  }

  return {
    async get() {
      const stale = !value || (ttlMs >= 0 && Date.now() - loadedAt > ttlMs);
      if (stale && !loading) await load();
      else if (loading) await loading;
      if (!value) {
        const cause = error || new Error("Library is unavailable.");
        throw cause;
      }
      return value;
    },
    async reload() {
      if (loading) await loading;
      return load();
    },
    invalidate() {
      value = null;
      error = null;
      loadedAt = 0;
    },
    state() {
      return {
        loaded: Boolean(value),
        error: error ? "Content could not be loaded." : null,
        stats: value?.stats ?? null
      };
    }
  };
}

function isSameHostOrigin(origin, request) {
  try {
    const parsed = new URL(origin);
    return parsed.host === request.headers.host;
  } catch {
    return false;
  }
}

function originAllowed(origin, request, config) {
  if (!origin) return true;
  if (config.allowedOrigins.includes(origin)) return true;
  return isSameHostOrigin(origin, request);
}

function setCORS(headers, origin, config, request) {
  if (!origin || !originAllowed(origin, request, config)) return;
  headers["access-control-allow-origin"] = origin;
  headers["access-control-allow-methods"] = "GET,POST,OPTIONS";
  headers["access-control-allow-headers"] = "content-type, x-import-token";
  headers["access-control-max-age"] = "600";
  headers.vary = "Origin";
}

function securityHeaders() {
  return {
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "x-frame-options": "DENY"
  };
}

function sendJSON(response, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
    ...securityHeaders(),
    ...extraHeaders
  });
  response.end(payload);
}

async function readRawBody(request, maxBytes) {
  const chunks = [];
  let size = 0;

  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new HTTPError(413, "body_too_large", "The request is too large.");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJSONBody(request, maxBytes) {
  const raw = await readRawBody(request, maxBytes);
  if (!raw.length) {
    throw new HTTPError(400, "invalid_json", "A JSON body is required.");
  }

  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new HTTPError(400, "invalid_json", "The request body is not valid JSON.");
  }
}

async function readMultipart(request, maxBytes, maxFiles) {
  const contentType = String(request.headers["content-type"] || "");
  if (!/^multipart\/form-data\b/i.test(contentType)) {
    throw new HTTPError(415, "unsupported_media_type", "Use multipart form data for file uploads.");
  }
  const raw = await readRawBody(request, maxBytes);
  if (!raw.length) {
    throw new HTTPError(400, "empty_upload", "Choose at least one file to import.");
  }

  let form;
  try {
    form = await new Response(raw, {
      headers: { "content-type": contentType }
    }).formData();
  } catch {
    throw new HTTPError(400, "bad_multipart", "The uploaded form could not be read.");
  }

  const fields = {};
  const files = [];
  for (const [name, value] of form.entries()) {
    if (typeof value === "string") {
      fields[name] = value;
      continue;
    }
    if (name !== "files" && name !== "file") continue;
    if (files.length >= maxFiles) {
      throw new HTTPError(413, "too_many_files", `The file limit is ${maxFiles}.`);
    }
    files.push({
      name: value.name || "upload",
      type: value.type || "application/octet-stream",
      buffer: Buffer.from(await value.arrayBuffer())
    });
  }
  return { fields, files };
}

async function importAction(action) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof ImportError || error?.name === "ImportError") {
      throw new HTTPError(
        error.status || 400,
        error.code || "import_error",
        error.message || "That import could not be completed."
      );
    }
    throw error;
  }
}

function clientIP(request, config) {
  if (config.trustProxy) {
    const forwarded = request.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim()) {
      return forwarded.split(",")[0].trim();
    }
  }
  return request.socket.remoteAddress || "unknown";
}

function createRateLimiter(config) {
  const hits = new Map();
  let day = new Date().toISOString().slice(0, 10);
  let dailyCount = 0;

  return function check(ip) {
    const now = Date.now();
    const currentDay = new Date(now).toISOString().slice(0, 10);
    if (currentDay !== day) {
      day = currentDay;
      dailyCount = 0;
    }
    if (config.dailyChatLimit > 0 && dailyCount >= config.dailyChatLimit) {
      throw new HTTPError(
        429,
        "daily_limit",
        "The assistant has reached its daily request limit."
      );
    }

    const entries = (hits.get(ip) || []).filter(
      timestamp => now - timestamp < config.rateLimitWindowMs
    );
    if (entries.length >= config.rateLimitRequests) {
      const retryAfter = Math.ceil(
        (config.rateLimitWindowMs - (now - entries[0])) / 1000
      );
      throw new HTTPError(
        429,
        "rate_limit",
        "Too many assistant requests. Try again shortly.",
        { "retry-after": String(Math.max(1, retryAfter)) }
      );
    }
    entries.push(now);
    hits.set(ip, entries);
    dailyCount += 1;

    if (hits.size > 5000) {
      for (const [key, timestamps] of hits) {
        if (!timestamps.some(timestamp => now - timestamp < config.rateLimitWindowMs)) {
          hits.delete(key);
        }
      }
    }
  };
}

function validateMessages(body, config) {
  if (!Array.isArray(body.messages) || !body.messages.length) {
    throw new HTTPError(400, "invalid_messages", "At least one message is required.");
  }
  if (body.messages.length > config.maxMessages) {
    throw new HTTPError(400, "too_many_messages", "Too many messages in the conversation.");
  }

  const messages = [];
  for (const message of body.messages) {
    if (!message || (message.role !== "user" && message.role !== "assistant")) {
      throw new HTTPError(400, "invalid_messages", "Messages must be from the reader or the assistant.");
    }
    if (typeof message.content !== "string" || !message.content.trim()) {
      throw new HTTPError(400, "invalid_messages", "Every message needs text.");
    }
    const content = message.content.trim();
    if (content.length > config.maxMessageLength) {
      throw new HTTPError(
        400,
        "message_too_long",
        `Messages must be ${config.maxMessageLength} characters or fewer.`
      );
    }
    messages.push({ role: message.role, content });
  }

  if (messages[messages.length - 1].role !== "user") {
    throw new HTTPError(400, "invalid_messages", "The last message must be from the reader.");
  }
  return messages;
}

function anchorFor(body, novel) {
  if (!novel || !body.context || typeof body.context !== "object") return null;
  const chapterNumber = Number(body.context.chapterNumber);
  const paragraphIndex = Number(body.context.paragraphIndex);
  if (!Number.isInteger(chapterNumber) || !Number.isInteger(paragraphIndex)) return null;
  const id = `${novel.slug}:ch:${chapterNumber}:${paragraphIndex}`;
  const doc = novel.passageById.get(id);
  if (!doc || doc.sourceType !== "chapter") return null;
  return doc;
}

function selectProvider(body, providers, config) {
  const requested = typeof body.provider === "string" ? body.provider.trim() : "";
  const providerId = requested || config.defaultProvider;
  if (!providerId) {
    throw new HTTPError(
      503,
      "no_provider",
      "No AI provider is configured on the assistant server."
    );
  }
  const provider = providers.get(providerId);
  if (!provider) {
    throw new HTTPError(
      400,
      "provider_not_available",
      "That AI provider is not configured on the assistant server."
    );
  }

  const model = typeof body.model === "string" && body.model.trim()
    ? body.model.trim()
    : provider.defaultModel;
  if (!provider.models.includes(model)) {
    throw new HTTPError(
      400,
      "model_not_available",
      "That model is not available for the selected provider."
    );
  }
  return { provider, model };
}

function assistantRoute({ config, providers, libraryStore }) {
  const rateLimit = createRateLimiter(config);

  return async function handle(request, response, requestId) {
    rateLimit(clientIP(request, config));
    const body = await readJSONBody(request, config.maxBodyBytes);
    const messages = validateMessages(body, config);

    let library;
    try {
      library = await libraryStore.get();
    } catch {
      throw new HTTPError(
        503,
        "library_unavailable",
        "The novel files could not be read on the assistant server."
      );
    }

    let novel = null;
    const novelSlug = typeof body.novel === "string" ? body.novel.trim() : "";
    if (novelSlug) {
      novel = library.novelBySlug.get(novelSlug) || null;
      if (!novel) {
        throw new HTTPError(404, "novel_not_found", "That novel is not available to the assistant.");
      }
    }

    const { provider, model } = selectProvider(body, providers, config);
    const question = messages[messages.length - 1].content;
    const anchor = anchorFor(body, novel);
    const currentChapter = novel && anchor
      ? novel.chapters.find(chapter => chapter.number === anchor.chapterNumber) || null
      : null;
    const spoilerProtection = body.spoilerProtection === true;
    const spoilerLimit = spoilerProtection && currentChapter
      ? currentChapter.number
      : null;

    const queries = [question];
    if (config.queryExpansion) {
      const expanded = await expandQueries({
        provider,
        model,
        messages,
        question,
        library,
        novel,
        anchor,
        maxTokens: config.maxExpansionTokens
      });
      queries.push(...expanded);
    }

    const intent = detectChronologicalIntent(question);
    let retrieval;
    if (novel) {
      let results = searchIndex(novel.index, queries, {
        anchorText: anchor?.text || "",
        anchorSeq: anchor?.seq ?? null,
        beforeIntent: intent.before,
        afterIntent: intent.after,
        limit: 32
      });
      const seen = new Set(results.map(result => result.doc.id));
      for (const result of anchorContext(novel.index, anchor, {
        beforeIntent: intent.before,
        afterIntent: intent.after
      })) {
        if (seen.has(result.doc.id)) continue;
        seen.add(result.doc.id);
        results.push(result);
      }
      if (spoilerLimit !== null) {
        results = results.filter(result =>
          result.doc.sourceType === "chapter" &&
          Number.isInteger(result.doc.chapterNumber) &&
          result.doc.chapterNumber <= spoilerLimit
        );
      }
      retrieval = {
        novel,
        byId: novel.passageById,
        results
      };
    } else {
      retrieval = {
        novel: null,
        byId: library.allPassageById,
        results: searchIndex(library.allIndex, queries, {
          anchorText: "",
          anchorSeq: null,
          beforeIntent: intent.before,
          afterIntent: intent.after,
          limit: 32
        })
      };
    }

    const result = await generateGroundedAnswer({
      provider,
      model,
      messages,
      question,
      candidates: retrieval.results,
      anchor,
      library,
      novel,
      currentChapter,
      spoilerLimit,
      maxTokens: config.maxAnswerTokens
    });

    sendJSON(response, 200, {
      ...result,
      meta: {
        provider: provider.id,
        providerName: provider.label,
        model,
        retrieved: retrieval.results.length,
        spoilerProtection: spoilerLimit !== null,
        spoilerLimit,
        requestId
      }
    });
  };
}

async function serveStatic(request, response, rootDirectory) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { allow: "GET, HEAD" });
    response.end("Method not allowed");
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  } catch {
    response.writeHead(400);
    response.end("Bad request");
    return;
  }

  if (pathname === "/") pathname = "/index.html";

  const isAllowedRoot = PUBLIC_ROOT_FILES.has(pathname);
  const isAllowedPrefix = PUBLIC_PREFIXES.some(prefix => pathname.startsWith(prefix));
  const extension = path.extname(pathname).toLowerCase();

  if (
    (!isAllowedRoot && !isAllowedPrefix) ||
    pathname.includes("\0") ||
    pathname.split("/").includes("..") ||
    !STATIC_EXTENSIONS.has(extension)
  ) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }

  const resolved = path.resolve(rootDirectory, `.${pathname}`);
  const relative = path.relative(rootDirectory, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }
  if (!stat.isFile()) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  response.writeHead(200, {
    "content-type": MIME_TYPES.get(extension) || "application/octet-stream",
    "content-length": stat.size,
    "cache-control": "no-cache",
    ...securityHeaders()
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  response.end(await fs.readFile(resolved));
}

export function createRequestHandler({
  rootDirectory,
  config,
  providers,
  libraryStore,
  importFetch = globalThis.fetch,
  importAllowPrivateHosts = false,
  log = console
}) {
  const handleAssistant = assistantRoute({ config, providers, libraryStore });
  const importer = createImporterService({
    rootDirectory,
    libraryStore,
    config,
    fetchImpl: importFetch,
    allowPrivateHosts: importAllowPrivateHosts
  });

  return async function handler(request, response) {
    const requestId = crypto.randomUUID();
    const started = Date.now();
    const origin = request.headers.origin;
    const headers = securityHeaders();
    setCORS(headers, origin, config, request);

    if (origin && !originAllowed(origin, request, config)) {
      sendJSON(response, 403, {
        error: { code: "origin_not_allowed", message: "This site may not use the assistant." }
      });
      return;
    }

    if (request.method === "OPTIONS") {
      response.writeHead(204, headers);
      response.end();
      return;
    }

    const url = new URL(request.url, "http://localhost");

    try {
      if (url.pathname === "/api/config") {
        if (request.method !== "GET") {
          throw new HTTPError(405, "method_not_allowed", "Use GET for this endpoint.");
        }
        sendJSON(response, 200, {
          assistantAvailable: providers.size > 0,
          providers: config.publicProviders,
          defaultProvider: config.defaultProvider,
          features: { queryExpansion: config.queryExpansion },
          limits: {
            maxMessageLength: config.maxMessageLength,
            maxMessages: config.maxMessages
          }
        }, headers);
        return;
      }

      if (url.pathname === "/api/health") {
        if (request.method !== "GET") {
          throw new HTTPError(405, "method_not_allowed", "Use GET for this endpoint.");
        }
        const state = libraryStore.state();
        sendJSON(response, state.loaded ? 200 : 503, {
          ok: state.loaded && !state.error,
          version: VERSION,
          assistantProviders: providers.size,
          library: state
        }, headers);
        return;
      }

      if (url.pathname === "/api/import/providers") {
        if (request.method !== "GET") {
          throw new HTTPError(405, "method_not_allowed", "Use GET for this endpoint.");
        }
        sendJSON(response, 200, importer.describe(), headers);
        return;
      }

      if (url.pathname === "/api/import/library") {
        if (request.method !== "GET") {
          throw new HTTPError(405, "method_not_allowed", "Use GET for this endpoint.");
        }
        importer.assertAuthorized(request);
        const result = await importAction(() => importer.listLibrary());
        sendJSON(response, 200, result, headers);
        return;
      }

      if (url.pathname === "/api/import/preview") {
        if (request.method !== "POST") {
          throw new HTTPError(405, "method_not_allowed", "Use POST for this endpoint.");
        }
        importer.assertAuthorized(request);
        const contentType = String(request.headers["content-type"] || "").toLowerCase();
        if (contentType.includes("multipart/form-data")) {
          const { fields, files } = await readMultipart(
            request,
            config.maxImportBytes || 50 * 1024 * 1024,
            config.maxImportFiles || 250
          );
          const result = await importAction(() => importer.previewUploads({
            files,
            sourceType: fields.sourceType || "files",
            targetSlug: fields.targetSlug || ""
          }));
          sendJSON(response, 200, result, headers);
          return;
        }
        if (contentType.includes("application/json")) {
          const body = await readJSONBody(
            request,
            config.maxImportBytes || 50 * 1024 * 1024
          );
          if (body.sourceType !== "web") {
            throw new HTTPError(400, "bad_source", "Web address previews must use sourceType web.");
          }
          const result = await importAction(() => importer.previewWeb({
            urls: body.urls,
            targetSlug: body.targetSlug || "",
            providerId: body.providerId || "public-web"
          }));
          sendJSON(response, 200, result, headers);
          return;
        }
        throw new HTTPError(
          415,
          "unsupported_media_type",
          "Send files as multipart form data or web addresses as JSON."
        );
      }

      if (url.pathname === "/api/import/save") {
        if (request.method !== "POST") {
          throw new HTTPError(405, "method_not_allowed", "Use POST for this endpoint.");
        }
        importer.assertAuthorized(request);
        const body = await readJSONBody(
          request,
          config.maxImportBytes || 50 * 1024 * 1024
        );
        const result = await importAction(() => importer.save(body));
        sendJSON(response, 200, result, headers);
        return;
      }

      if (url.pathname === "/api/assistant") {
        if (request.method !== "POST") {
          throw new HTTPError(405, "method_not_allowed", "Use POST for this endpoint.");
        }
        await handleAssistant(request, response, requestId);
        if (config.logRequests) {
          log.info?.(`assistant ${requestId} ok ${Date.now() - started}ms`);
        }
        return;
      }

      if (url.pathname.startsWith("/api/")) {
        throw new HTTPError(404, "not_found", "Unknown assistant endpoint.");
      }

      await serveStatic(request, response, rootDirectory);
    } catch (error) {
      const isImportError = error instanceof ImportError || error?.name === "ImportError";
      const status = error instanceof HTTPError
        ? error.status
        : (isImportError
          ? error.status || 400
          : (error?.name === "ProviderError" ? httpStatusForProviderError(error) : 500));
      const code = error instanceof HTTPError
        ? error.code
        : (isImportError
          ? error.code || "import_error"
          : (error?.name === "ProviderError" ? error.code : "internal_error"));
      const message = error instanceof HTTPError
        ? error.message
        : (isImportError
          ? error.message
          : (error?.name === "ProviderError"
            ? publicProviderMessage(error)
            : "The assistant could not complete that request."));
      const extra = error instanceof HTTPError ? error.headers : {};

      if (!response.headersSent) {
        sendJSON(response, status, {
          error: { code, message, requestId }
        }, { ...headers, ...extra });
      }
      if (config.logRequests) {
        log.warn?.(`assistant ${requestId} ${code} ${Date.now() - started}ms`);
      }
    }
  };
}

export function createServer(options) {
  const handler = createRequestHandler(options);
  return http.createServer((request, response) => {
    handler(request, response).catch(() => {
      if (!response.headersSent) {
        response.writeHead(500, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({
          error: { code: "internal_error", message: "The server could not complete that request." }
        }));
      } else {
        response.end();
      }
    });
  });
}
