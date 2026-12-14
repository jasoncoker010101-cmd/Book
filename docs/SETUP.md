# Setup and deployment

## What can run where

| Part | GitHub Pages | Node server |
| --- | --- | --- |
| Library, book page, reader | Yes | Yes |
| Chapter files and static assets | Yes | Yes |
| Reading progress and display settings | Browser local storage | Browser local storage |
| Favorites, history, notes, passages, bookmarks, reading time | Browser local storage | Browser local storage |
| Provider keys | Never | Private environment only |
| `/api/assistant` | No | Yes |
| Importer page and preview | Preview page loads; saving needs a writable server | Yes with writable `novels/` |
| Imported chapters readable | No, until files are published | Yes, after save and cache reload |

GitHub Pages is a static host. It cannot safely hold an API key, run provider requests, or write new chapter files. The assistant and saving imports therefore require the Node service in `server/`.

## Local reading only

Requirements: Node 20 or newer. Install dependencies once (JSZip and PDF.js are runtime packages used by the importer):

```bash
npm install
npm start
```

Open <http://localhost:8787>. The library, book page, reader, search, notebook, favorites, and statistics work. The assistant opens, shows “What may I help you with?”, and reports that no AI provider is configured. It does not invent an answer.

## Local importer

Open <http://localhost:8787/import.html>. The same Node process serves the page and writes to `novels/`.

Local writes work without `IMPORT_TOKEN` because the request comes from the same machine. This is convenient for development but is not intended as a public deployment. To require a token, set `IMPORT_TOKEN` and enter it in the importer. The token is kept in that tab's session storage, not in a committed file.

The importer accepts EPUB, PDF, DOCX, TXT, Markdown, ZIP, batch chapter files, public web pages, and JSON/CSV reading-app exports. It always previews before saving. See [NOVEL_DATA.md](NOVEL_DATA.md) for the written layout and [ARCHITECTURE.md](ARCHITECTURE.md) for the provider and security model.

Official reading-app account connections are not configured. That path shows as unavailable; use a user-supplied export.

If the page cannot reach a writable server, it says so and disables **Preview**. It does not show a fake success.

## Local assistant

1. Copy the environment template:

   ```bash
   cp .env.example .env
   ```

2. Add at least one real provider key to `.env`:

   ```dotenv
   OPENAI_API_KEY=...
   ```

   or

   ```dotenv
   ANTHROPIC_API_KEY=...
   ```

   or

   ```dotenv
   GOOGLE_API_KEY=...
   ```

3. Restart `npm start`.

4. Confirm the public configuration at <http://localhost:8787/api/config> lists only provider names and model IDs. It should never contain a key.

5. Open the reader, open the assistant, and choose the provider and model in the assistant settings.

Provider endpoints used by the adapters:

- OpenAI: `POST {OPENAI_BASE_URL}/chat/completions`
- Anthropic: `POST {ANTHROPIC_BASE_URL}/messages`
- Google: `POST {GOOGLE_BASE_URL}/models/{model}:generateContent`

The default base URLs are the public APIs for those services. You can change models with the `*_MODELS` and `*_DEFAULT_MODEL` variables.

## Local-only reader data

These keys live in the browser origin that serves the site:

| Key | Contents |
| --- | --- |
| `bookroom.progress.v2.<slug>` | Chapter positions and completion |
| `bookroom.reader.settings.v1` | Text size, line height, and width |
| `bookroom.theme.v1` | Light, dark, or system theme |
| `bookroom.ai.selection.v1` | Provider, model, and spoiler-protection choice |
| `bookroom.library.v1` | Favorites, history, reading seconds, sessions, and reading days |
| `bookroom.study.v1` | Chapter notes, saved passages, bookmarks, and personal character notes |

Clearing site data removes these. Data on `http://localhost:8787` does not appear on the GitHub Pages site, and the reverse is also true. No account or cloud sync is provided.

The saved-passage and character-note features are reader annotations only. They do not create canon character profiles and are not included in assistant retrieval.

## Put the reading site on GitHub Pages

The repository's Pages deployment publishes static files only.

- `index.html`, `book.html`, `reader.html`, `import.html`
- `assets/`
- `novels/`
- `favicon.svg`

The `.nojekyll` file prevents Jekyll processing. If the repository uses the included workflow, pushes to `main` deploy through GitHub Actions. If Pages is set to deploy from the `main` branch root, the same files are published directly.

The chapter files are served as-is from `novels/`. The reader fetches those files; it does not contain duplicated chapter prose.

`import.html` loads on Pages, but it cannot save there. With no writable import server, the page reports that and keeps Preview disabled. A static deployment also cannot serve chapter files that were written on a separate server. Hosting only the importer API elsewhere is not enough for the Pages reader to show new chapters; host the reading site and importer on the Node server when imports must be readable immediately.

## Host the assistant separately

Use any Node 20 host that supports private environment variables and HTTPS. This repository does not purchase or configure a host for you.

### Docker

```bash
docker build -t bookroom .
docker run --rm -p 8787:8787 --env-file .env \
  -v bookroom-novels:/app/novels bookroom
```

The named volume keeps imported novels after the container is replaced. On first use Docker copies the image's existing `novels/` content into the empty volume. Without a volume, imports exist only for that container's lifetime. The server process must be able to write `/app/novels`.

Set `IMPORT_TOKEN` before exposing the importer. `IMPORT_ALLOW_LOCAL=true` alone only permits same-machine writes and is not suitable behind a public proxy.

Put the service behind HTTPS. Set:

```dotenv
ALLOWED_ORIGINS=https://jasoncoker010101-cmd.github.io
```

If you use a custom domain, add its exact origin too. Origins are scheme plus host, with no trailing path.

Only set `TRUST_PROXY=true` when a trusted reverse proxy sets `X-Forwarded-For`; otherwise clients could spoof their rate-limit address.

Health check:

```bash
curl https://your-assistant.example.com/api/health
```

It reports whether the novel files loaded and how many providers are configured. It does not return keys.

### Connect the static site to the service

Edit `assets/config.js`:

```js
window.BOOKROOM_CONFIG = {
  assistantApiBase: "https://your-assistant.example.com",
  importApiBase: "https://your-assistant.example.com"
};
```

Leave `assistantApiBase` empty when the reading pages and API are served by the same Node server.

The browser calls `/api/config` and `/api/assistant` on that base. The importer calls `/api/import/*` on `importApiBase`. No key is added to `assets/config.js`, HTML, or any browser JavaScript. A provider key or import token must never be placed there.

If the static site stays on Pages while the API runs elsewhere, imports are saved to the API host's library, but the Pages reader will not see the new chapter files. Deploy the reading pages from the same Node host for end-to-end imports.

## Environment reference

| Variable | Purpose | Default |
| --- | --- | --- |
| `PORT` | Node listen port | `8787` |
| `HOST` | Node bind address | `0.0.0.0` |
| `OPENAI_API_KEY` | Enables OpenAI | unset |
| `ANTHROPIC_API_KEY` | Enables Anthropic | unset |
| `GOOGLE_API_KEY` | Enables Google | unset |
| `DEFAULT_PROVIDER` | Initial provider | first configured |
| `ALLOWED_ORIGINS` | Comma-separated browser origins | localhost and the project Pages origin |
| `TRUST_PROXY` | Trust proxy forwarding header | `false` |
| `QUERY_EXPANSION` | Provider-assisted search expansion | `true` |
| `PROVIDER_TIMEOUT_MS` | Upstream request timeout | `45000` |
| `RATE_LIMIT_REQUESTS` | Requests per IP per window | `20` |
| `RATE_LIMIT_WINDOW_MS` | Rate-limit window | `600000` |
| `DAILY_CHAT_LIMIT` | Process-wide daily assistant cap; `0` disables | `500` |
| `CORPUS_RELOAD_MS` | Novel reload interval | `15000` |
| `LOG_REQUESTS` | Log request IDs and status, not messages | `false` |
| `IMPORT_TOKEN` | Required token for import writes when set | unset |
| `IMPORT_ALLOW_LOCAL` | Allow token-free writes from loopback | `true` |
| `MAX_IMPORT_BYTES` | Per-file/upload body limit | `52428800` |
| `MAX_IMPORT_FILES` | Files or web addresses per import | `250` |
| `MAX_IMPORT_CHAPTERS` | Detected chapters per import | `2000` |
| `MAX_IMPORT_DECOMPRESSED_BYTES` | ZIP/EPUB decompression limit | `167772160` |
| `IMPORT_PREVIEW_TTL_MS` | In-memory preview lifetime | `1800000` |

See `.env.example` for the full list.

## Troubleshooting

### The assistant says no provider is configured

No `*_API_KEY` reached the server process. Check the host's environment settings, restart the service, and inspect `/api/config`.

### The assistant says the server is not connected

The page cannot reach `assistantApiBase`. Check the URL, HTTPS certificate, and that `/api/health` responds.

### The browser reports an origin error

Add the exact site origin to `ALLOWED_ORIGINS`, including `https://`, then restart.

### A provider rejects the key

The server returns a safe error message. Keys are not included in API responses or logs from this project. Verify the key and model with the provider.

### Chapter text does not update

The assistant caches novel content for `CORPUS_RELOAD_MS`. After an import, the server asks the library store to reload. If that fails, the save response warns you to restart the server. The static reader fetches chapter files directly, so refresh after a Pages deployment completes.

### The importer says no writable server answered

The page could not reach `/api/import/providers`. On static GitHub Pages that is expected. Run the Node server, or set `importApiBase` to a reachable Node host. A reachable host still needs a writable `novels/` directory.

### The importer asks for a token or rejects a write

The server has `IMPORT_TOKEN` set. Enter the same value in the importer. If the server has no token and `IMPORT_ALLOW_LOCAL=false`, writes are disabled by design. Set a token instead of exposing token-free writes.

### A website import is refused

The web importer only accepts public server-rendered HTML or plain text. It refuses private/local addresses, sign-in pages, paywalls, DRM, and pages that need JavaScript. That is deliberate; use a file the service permits you to export.
