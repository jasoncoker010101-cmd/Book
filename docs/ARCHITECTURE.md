# Architecture and security

## Shape of the system

```text
Browser
  index.html / book.html / reader.html / import.html
  assets/*.js
    |
    |-- fetches chapter files from novels/ (static)
    |-- searches chapters and renders reader tools
    |-- stores progress, display settings, library, and study state in localStorage
    |
    |-- POST /api/assistant (only when the reader asks)
    `-- POST /api/import/preview and /api/import/save (only from importer)
             |
             v
Node 20 server
  static file server
  /api/config
  /api/health
  /api/assistant
  /api/import/providers
  /api/import/library
  /api/import/preview
  /api/import/save
    |
    |-- shared Markdown parser
    |-- novel + reference index
    |-- BM25 retrieval and passage context
    |-- answer prompt and answer validation
    |-- importer format, web, export, and chapter detection modules
    |-- preview store and atomic novel writes
    `-- provider adapter (OpenAI / Anthropic / Google)
             |
             v
        Provider API using a server-side key
```

The browser never receives provider credentials or the import token in committed files. GitHub Pages can host the left side only; the right side needs a Node host with writable storage.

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

## Importer flow

`import.html` is a separate page and does not change reader logic. Its flow is:

1. `GET /api/import/providers` reports whether an import service answered, which formats exist, provider descriptors, auth mode, and limits. It does not require a token.
2. The page enables preview only after that check succeeds. If no service answers, it reports the limitation and keeps Preview disabled.
3. `POST /api/import/preview` accepts multipart uploads or JSON web addresses. `GET /api/import/library` and save operations require the import token when the server has one.
4. Upload parsing turns EPUB, PDF, DOCX, TXT, Markdown, and ZIP content into text documents plus optional metadata. JSON and CSV exports use the export path.
5. `splitTextIntoChapters()` finds headings, filename hints, and chapter numbers. `prepareChapters()` orders them naturally, fingerprints bodies for duplicates, finds missing number ranges, marks sections without a reliable heading, and makes chapter numbers unique for the preview.
6. The preview keeps chapter bodies in server memory under a random ID for `IMPORT_PREVIEW_TTL_MS`. The browser receives titles, numbers, order, warnings, short excerpts, and a duplicate flag, not the full book.
7. Manual corrections return chapter inclusion, number, and title only. Book title, slug, author, description, and genre can be corrected for a new novel.
8. Saving a new novel writes a temporary directory under `novels/`, then renames it into place and atomically updates `novels/index.json`. A failed index update removes the new directory.
9. Saving additional chapters writes new files with exclusive-create flags, then atomically updates the existing `book.json` and inserts the new chapter entries in number order. It never rewrites an existing chapter file.
10. Saves are serialized inside one process. After a successful write, `libraryStore.reload()` refreshes retrieval for the assistant. If reload fails, the response says files were saved but the cache did not refresh.

The provider architecture lives in `server/importers/providers.js`.

- Web providers are registered with a descriptor and a `run(urls)` function. The generic public-web provider is active.
- Reading-app providers are descriptors. The user-export provider is active. The official account-API descriptor is explicitly unavailable because no authorized integration exists.
- Adding a provider means implementing its adapter and registering it; preview and save do not need site-specific branches.
- A provider is never reported as available merely because a descriptor exists.

The public-web importer allows only `http` and `https`, rejects embedded credentials and private/local hostnames, resolves DNS and rejects private addresses, rechecks redirects, uses no cookies or account credentials, caps redirects, time, and bytes, and accepts only HTML or plain text. Sign-in, payment, and DRM responses become explanations, not bypass attempts.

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
- Import writes require `X-Import-Token` when `IMPORT_TOKEN` is set, compared in constant time. Without a token, writes are limited to loopback unless `IMPORT_ALLOW_LOCAL=false` disables them.
- The import token is not written to `assets/config.js` or any committed browser file. The importer keeps it in `sessionStorage` for that tab.
- Imported library paths and chapter paths are resolved and checked to stay inside the library/book directory. New chapter files use exclusive creation.
- Upload count, per-import bytes, decompressed bytes, chapter count, and preview lifetime are capped by server config.
- Web imports block private and local network targets and do not forward browser cookies or authorization headers.

## Known limits

- In-memory rate limits reset when the process restarts and are per process. Multiple server instances need a shared limiter.
- Lexical retrieval can miss paraphrases that share no vocabulary; provider query expansion reduces but does not eliminate this.
- Live provider calls require keys and a host. The included automated tests use local HTTP test doubles for adapter and route behavior, not production AI responses.
- GitHub Pages alone cannot provide the assistant API or persist imports. A static page also cannot serve chapter files written on another host.
- Importer previews are in memory and disappear on restart. Save is serialized per process, not coordinated across multiple server instances sharing a directory.
- Official reading-app account APIs are not implemented. Each needs its own authorized integration and server credentials. User-supplied JSON/CSV exports work.
- Web import supports public server-rendered HTML and plain text. It does not run JavaScript, sign in, bypass paywalls or DRM, or read pages that block automated requests.
- PDF import needs a text layer. Scanned PDFs need OCR, which is not included.
- Binary formats are normalized to Markdown chapter files. Prose is not rewritten or summarized, but fonts, images, page headers, exact line breaks, and source formatting are not preserved byte-for-byte.
- Reader accounts, cloud sync, public profiles, comments, and community features are not implemented.
- The site does not generate canon character profiles, relationship graphs, or event timelines. Character notes in the notebook are entered by the reader.
- Search is local lexical matching over the actual chapter files, not semantic search.
