import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

import { createLibraryStore, createServer } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import { buildProviders } from "../server/providers/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

async function startApp(env = {}, fetchImpl) {
  const config = loadConfig({
    QUERY_EXPANSION: "false",
    LOG_REQUESTS: "false",
    ...env
  });
  const providers = fetchImpl
    ? buildProviders(config, { fetchImpl })
    : buildProviders(config);
  const libraryStore = createLibraryStore(root, 60_000);
  const server = createServer({
    rootDirectory: root,
    config,
    providers,
    libraryStore
  });
  const url = await listen(server);
  return { server, url, config };
}

async function startUpstream(handler) {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    let body = null;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    requests.push({
      url: request.url,
      headers: request.headers,
      body
    });
    await handler(request, response, body, requests.length);
  });
  const url = await listen(server);
  return { server, url, requests };
}

function close(server) {
  return new Promise(resolve => server.close(resolve));
}

function json(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload)
  });
  response.end(payload);
}

test("provider adapters call the documented OpenAI, Anthropic, and Google endpoints", async t => {
  const upstream = await startUpstream((request, response, body) => {
    if (request.url === "/openai/chat/completions") {
      json(response, 200, {
        choices: [{ message: { content: "openai text" } }],
        usage: { total_tokens: 3 }
      });
      return;
    }
    if (request.url === "/anthropic/messages") {
      json(response, 200, {
        content: [{ type: "text", text: "anthropic text" }],
        usage: { input_tokens: 2 }
      });
      return;
    }
    if (request.url.startsWith("/google/models/")) {
      json(response, 200, {
        candidates: [{ content: { parts: [{ text: "google text" }] } }],
        usageMetadata: { totalTokenCount: 4 }
      });
      return;
    }
    json(response, 404, { error: "unknown endpoint" });
  });
  t.after(() => close(upstream.server));

  const config = {
    providerTimeoutMs: 5_000,
    providers: [
      {
        id: "openai",
        label: "OpenAI",
        kind: "openai",
        apiKey: "openai-test-key",
        baseUrl: `${upstream.url}/openai`,
        models: ["gpt-test"],
        defaultModel: "gpt-test"
      },
      {
        id: "anthropic",
        label: "Anthropic",
        kind: "anthropic",
        apiKey: "anthropic-test-key",
        baseUrl: `${upstream.url}/anthropic`,
        models: ["claude-test"],
        defaultModel: "claude-test"
      },
      {
        id: "google",
        label: "Google",
        kind: "google",
        apiKey: "google-test-key",
        baseUrl: `${upstream.url}/google`,
        models: ["gemini-test"],
        defaultModel: "gemini-test"
      }
    ]
  };
  const providers = buildProviders(config);
  const args = {
    system: "system text",
    messages: [{ role: "user", content: "reader question" }],
    maxTokens: 100
  };

  assert.equal(
    (await providers.get("openai").complete({ ...args, model: "gpt-test" })).text,
    "openai text"
  );
  assert.equal(
    (await providers.get("anthropic").complete({ ...args, model: "claude-test" })).text,
    "anthropic text"
  );
  assert.equal(
    (await providers.get("google").complete({ ...args, model: "gemini-test" })).text,
    "google text"
  );

  assert.equal(upstream.requests[0].url, "/openai/chat/completions");
  assert.equal(upstream.requests[0].headers.authorization, "Bearer openai-test-key");
  assert.equal(upstream.requests[0].body.model, "gpt-test");

  assert.equal(upstream.requests[1].url, "/anthropic/messages");
  assert.equal(upstream.requests[1].headers["x-api-key"], "anthropic-test-key");
  assert.equal(upstream.requests[1].headers["anthropic-version"], "2023-06-01");

  assert.equal(
    upstream.requests[2].url,
    "/google/models/gemini-test:generateContent"
  );
  assert.equal(upstream.requests[2].headers["x-goog-api-key"], "google-test-key");
});

test("assistant endpoint returns a grounded answer from a real upstream request", async t => {
  const answerText = "Jay is on the rooftop, watching the clouds drift.";
  const upstream = await startUpstream((request, response, body) => {
    const prompt = body?.messages?.at(-1)?.content || "";
    const match = prompt.match(/\[(gilded-fall:ch:\d+:\d+)\]/);
    assert.ok(match, "the answer prompt should contain supplied passage IDs");
    const id = match[1];
    json(response, 200, {
      choices: [{
        message: {
          content: JSON.stringify({
            answer: answerText,
            status: "confirmed",
            claims: [{
              text: "Jay is on the rooftop.",
              status: "confirmed",
              evidence: [id]
            }],
            citations: [id],
            unanswered: []
          })
        }
      }],
      usage: { total_tokens: 20 }
    });
  });
  t.after(() => close(upstream.server));

  const app = await startApp({
    OPENAI_API_KEY: "test-secret-key",
    OPENAI_BASE_URL: `${upstream.url}/v1`,
    OPENAI_MODELS: "gpt-test",
    OPENAI_DEFAULT_MODEL: "gpt-test"
  });
  t.after(() => close(app.server));

  const configResponse = await fetch(`${app.url}/api/config`);
  assert.equal(configResponse.status, 200);
  const configBody = await configResponse.text();
  assert.ok(configBody.includes("gpt-test"));
  assert.ok(!configBody.includes("test-secret-key"));

  const response = await fetch(`${app.url}/api/assistant`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content: "Jay rooftop watching clouds" }],
      novel: "gilded-fall"
    })
  });
  assert.equal(response.status, 200);
  const data = await response.json();

  assert.equal(data.answer, answerText);
  assert.equal(data.status, "confirmed");
  assert.equal(data.grounded, true);
  assert.equal(data.meta.provider, "openai");
  assert.equal(data.meta.model, "gpt-test");
  assert.equal(data.citations[0].novel, "gilded-fall");
  assert.equal(data.citations[0].sourceType, "chapter");
  assert.equal(data.citations[0].chapterNumber, 1);
  assert.ok(Number.isInteger(data.citations[0].paragraphIndex));
  assert.ok(!JSON.stringify(data).includes("test-secret-key"));

  assert.equal(upstream.requests.length, 1);
  assert.ok(upstream.requests[0].url.endsWith("/chat/completions"));
  assert.equal(upstream.requests[0].headers.authorization, "Bearer test-secret-key");
  assert.ok(upstream.requests[0].body.messages.at(-1).content.includes("SUPPLIED PASSAGES"));
});

test("no configured provider returns an honest 503 instead of a fake answer", async t => {
  const app = await startApp();
  t.after(() => close(app.server));

  const response = await fetch(`${app.url}/api/assistant`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content: "Who dies?" }],
      novel: "gilded-fall"
    })
  });
  assert.equal(response.status, 503);
  const data = await response.json();
  assert.equal(data.error.code, "no_provider");
  assert.match(data.error.message, /No AI provider is configured/);
});

test("provider authentication failures are reported without leaking credentials", async t => {
  const upstream = await startUpstream((request, response) => {
    json(response, 401, { error: { message: "invalid key" } });
  });
  t.after(() => close(upstream.server));

  const app = await startApp({
    OPENAI_API_KEY: "do-not-leak-this-key",
    OPENAI_BASE_URL: `${upstream.url}/v1`,
    OPENAI_MODELS: "gpt-test",
    OPENAI_DEFAULT_MODEL: "gpt-test"
  });
  t.after(() => close(app.server));

  const response = await fetch(`${app.url}/api/assistant`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content: "Jay rooftop" }],
      novel: "gilded-fall"
    })
  });

  assert.equal(response.status, 502);
  const text = await response.text();
  assert.match(text, /rejected the server's API key/);
  assert.ok(!text.includes("do-not-leak-this-key"));
});

test("bad requests and disallowed origins are rejected before any provider call", async t => {
  const app = await startApp({
    OPENAI_API_KEY: "test-secret-key",
    OPENAI_MODELS: "gpt-test",
    OPENAI_DEFAULT_MODEL: "gpt-test"
  });
  t.after(() => close(app.server));

  const invalid = await fetch(`${app.url}/api/assistant`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: [] })
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, "invalid_messages");

  const blocked = await fetch(`${app.url}/api/assistant`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://not-allowed.example"
    },
    body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] })
  });
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error.code, "origin_not_allowed");
});

test("spoiler protection caps retrieval and prompt chapters to the reader's current chapter", async t => {
  const prompts = [];
  const upstream = await startUpstream((request, response, body) => {
    const prompt = body?.messages?.at(-1)?.content || "";
    prompts.push(prompt);
    json(response, 200, {
      choices: [{
        message: {
          content: JSON.stringify({
            answer: "The available text does not answer that.",
            status: "unanswered",
            claims: [],
            citations: [],
            unanswered: ["The requested later event is not available."]
          })
        }
      }]
    });
  });
  t.after(() => close(upstream.server));

  const app = await startApp({
    OPENAI_API_KEY: "test-secret-key",
    OPENAI_BASE_URL: `${upstream.url}/v1`,
    OPENAI_MODELS: "gpt-test",
    OPENAI_DEFAULT_MODEL: "gpt-test"
  });
  t.after(() => close(app.server));

  const payload = {
    messages: [{ role: "user", content: "What did the baker do when the guards reached the castle gate?" }],
    novel: "gilded-fall",
    context: { chapterNumber: 1, paragraphIndex: 0 }
  };

  const protectedResponse = await fetch(`${app.url}/api/assistant`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...payload, spoilerProtection: true })
  });
  assert.equal(protectedResponse.status, 200);
  const protectedData = await protectedResponse.json();
  assert.equal(protectedData.meta.spoilerProtection, true);
  assert.equal(protectedData.meta.spoilerLimit, 1);
  assert.ok(prompts[0].includes("[gilded-fall:ch:1:"));
  assert.ok(!prompts[0].includes("[gilded-fall:ch:2:"));
  assert.match(prompts[0], /Spoiler protection: answers must stay within chapters 1 through 1/);

  const openResponse = await fetch(`${app.url}/api/assistant`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...payload, spoilerProtection: false })
  });
  assert.equal(openResponse.status, 200);
  const openData = await openResponse.json();
  assert.equal(openData.meta.spoilerProtection, false);
  assert.equal(openData.meta.spoilerLimit, null);
  assert.ok(prompts[1].includes("[gilded-fall:ch:2:"), "unprotected retrieval should include later chapters");
});
