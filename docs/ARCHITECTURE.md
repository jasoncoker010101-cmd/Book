# Architecture and security

## Shape of the system

```text
Browser
  index.html / book.html / reader.html
  assets/*.js
    |
    |-- fetches chapter files from novels/ (static)
    |-- searches chapters and renders reader tools
    |-- stores progress, display settings, library, and study state in localStorage
    |
    `-- POST /api/assistant (only when the reader asks)
             |
             v
Node 20 server
  static file server
  /api/config
  /api/health
  /api/assistant
    |
    |-- shared Markdown parser
    |-- novel + reference index
    |-- BM25 retrieval and passage context
    |-- answer prompt and answer validation
    `-- provider adapter (OpenAI / Anthropic / Google)
             |
             v
        Provider API using a server-side key
```

The browser never receives provider credentials. GitHub Pages can host the left side only; the right side needs a Node host.

## Reading pages

- `index.html` loads `novels/index.json`, then each book's metadata for the library.
- `book.html` shows book details and chapters underneath, plus saved progress.
- `reader.html` fetches the selected chapter file from `novels/` and renders the shared parser's blocks.
- Paragraph elements carry `data-paragraph`, matching the shared parser's `paragraphIndex`.
- Progress stores a fraction and anchor paragraph under `bookroom.progress.v2.<slug>`.
- Theme is stored separately. Text size and line height use `bookroom.reader.settings.v1`.
- Citation links use `reader.html?novel=...&chapter=...&p=...&highlight=1`, which opens the chapter and highlights that paragraph.
- `window.BookroomReader.jumpToCitation()` lets the assistant switch chapters and highlight without duplicating reader logic.
- `assets/reader-tools.js` injects across-chapter search, the notebook, saved passages, bookmarks, personal character notes, and fullscreen controls into the existing reader.
- Across-chapter search fetches the real chapter files through the reader's parser. It does not copy prose into JavaScript.
- `assets/platform-state.js` owns additive local state. It does not migrate or delete the earlier progress and settings keys.
- Saved passages are rendered as `mark.saved-passage` using chapter, paragraph, and character offsets. Bookmarks use the reader's current paragraph and progress.

## Reader platform state

All platform state is local to the browser origin:

- `bookroom.library.v1` stores favorites, reading history, and per-novel seconds, sessions, and reading days.
- `bookroom.study.v1` stores chapter notes, saved passages, bookmarks, and personal character notes.
- Streaks and chapters finished are derived at render time from those records and the existing per-novel progress.
- Reader annotations are not sent to the assistant and are not treated as canon.

There is no account layer, database, or sync service. A new browser or a different origin starts with empty platform state.

The pages use no external fonts, cover images, or third-party frontend scripts. The visual system is strictly black, white, and grey.

## Assistant request flow

1. The browser posts recent messages, the current novel/chapter/paragraph context, and the selected provider/model.
2. The server validates methods, origin, body size, message roles, message count, message length, provider, and model.
3. The rate limiter checks the client address and the process-wide daily cap.
4. The server selects the novel from the server-side library index.
5. If the request enables spoiler protection, the server caps eligible chapter material to chapters at or before the reader's current chapter.
6. If enabled, the provider expands the question into short search queries. Failure here falls back to the reader's original wording.
7. BM25-style retrieval searches chapter and reference passages. Phrase matches, names, and anchor proximity add weight. Before/after-scene questions add nearby chapter passages.
8. The selected passages, the current passage, and the question are sent to the provider with a strict grounding prompt. Later chapter titles are filtered from the prompt when spoiler protection is active.
9. The provider must return JSON with an answer, status, claims, citations, and unanswered items.
10. The server validates that JSON before returning it.

## Grounding and answer validation

The prompt requires the model to use only supplied passages and to distinguish:

- `confirmed` — directly stated
- `speculation` — suggested or inferred, not established
- `unanswered` — not answered by available files

Server-side validation is not limited to prompt wording:

- Citation IDs are accepted only if they identify a passage actually supplied in that request.
- Claim evidence is filtered the same way.
- A confirmed claim without valid evidence is dropped.
- A `confirmed` or `partial` answer with no valid citation is replaced by an unanswered result.
- Unsupported citation IDs never reach the browser as citations.
- A malformed provider response becomes a safe provider error.

This prevents the browser from opening a fabricated chapter or paragraph. It cannot make a language model omniscient; live answer quality still depends on retrieval and the selected model.

## Spoiler protection

The reader sends its current chapter with a spoiler-protection flag, on by default. When the server accepts that request:

- Retrieval results are limited to chapter passages with a chapter number at or before the reader's chapter.
- Later chapter titles are removed from the prompt.
- The response metadata reports whether the cap was applied.

This is a reading-experience control, not an access-control boundary. Chapter files are public static files and remain directly accessible. It also depends on the chapter supplied by the client, so it should not be used to protect unpublished or restricted material.

## Retrieval scale

Each novel is indexed separately from its chapter and reference files. The library also has a combined index. The index is built at load time from paragraphs, so adding novels or chapters requires no changes to the assistant code.

The server caches the library and reloads it after `CORPUS_RELOAD_MS`. The current implementation is in-memory BM25-style lexical retrieval with query expansion. It deliberately has no vector database dependency. For a much larger corpus, the retrieval module can be replaced behind `searchIndex()` without changing the reader or route contract.

## Providers

Adapters live in `server/providers/`:

- `openai.js` uses the OpenAI chat completions endpoint.
- `anthropic.js` uses the Anthropic messages endpoint.
- `google.js` uses the Gemini generateContent endpoint.

Each adapter implements the same `complete({ model, system, messages, maxTokens })` contract and normalizes provider errors. Adding another provider means adding an adapter and registering it in `server/providers/index.js`; the frontend settings come from `/api/config`, so the website does not need to be rebuilt around a new model.

Only providers with a configured key are exposed as available. An unconfigured provider is not simulated.

## Security controls

- Keys exist only in server environment variables.
- `.env` and `.env.*` are ignored by Git; `.env.example` contains names only.
- `/api/config` exposes provider names and model IDs, never keys.
- Error responses use public messages and do not echo credentials.
- Request bodies are capped at 100 KB by default.
- Upstream requests time out at 45 seconds by default.
- CORS checks an origin allowlist and same-host origins.
- Rate limiting is per IP; the daily cap is process-wide.
- Security headers include `nosniff`, `same-origin` referrer policy, and `DENY` framing.
- Request logging is off by default and never logs message text.
- Static serving allows only known pages, `assets/`, `shared/`, and `novels/`, with path traversal checks.

## Known limits

- In-memory rate limits reset when the process restarts and are per process. Multiple server instances need a shared limiter.
- Lexical retrieval can miss paraphrases that share no vocabulary; provider query expansion reduces but does not eliminate this.
- Live provider calls require keys and a host. The included automated tests use local HTTP test doubles for adapter and route behavior, not production AI responses.
- GitHub Pages alone cannot provide the assistant API.
- Reader accounts, cloud sync, uploads, public profiles, comments, and community features are not implemented.
- The site does not generate canon character profiles, relationship graphs, or event timelines. Character notes in the notebook are entered by the reader.
- Search is local lexical matching over the actual chapter files, not semantic search.
