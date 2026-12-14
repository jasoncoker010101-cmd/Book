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

GitHub Pages is a static host. It cannot safely hold an API key or run provider requests. The assistant therefore requires the Node service in `server/`.

## Local reading only

Requirements: Node 20 or newer. There are no runtime npm dependencies.

```bash
npm start
```

Open <http://localhost:8787>. The library, book page, reader, search, notebook, favorites, and statistics work. The assistant opens, shows “What may I help you with?”, and reports that no AI provider is configured. It does not invent an answer.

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

- `index.html`, `book.html`, `reader.html`
- `assets/`
- `novels/`
- `favicon.svg`

The `.nojekyll` file prevents Jekyll processing. If the repository uses the included workflow, pushes to `main` deploy through GitHub Actions. If Pages is set to deploy from the `main` branch root, the same files are published directly.

The chapter files are served as-is from `novels/`. The reader fetches those files; it does not contain duplicated chapter prose.

## Host the assistant separately

Use any Node 20 host that supports private environment variables and HTTPS. This repository does not purchase or configure a host for you.

### Docker

```bash
docker build -t bookroom .
docker run --rm -p 8787:8787 --env-file .env bookroom
```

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
  assistantApiBase: "https://your-assistant.example.com"
};
```

Leave `assistantApiBase` empty when the reading pages and API are served by the same Node server.

The browser calls `/api/config` and `/api/assistant` on that base. No key is added to `assets/config.js`, HTML, or any browser JavaScript.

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

The assistant caches novel content for `CORPUS_RELOAD_MS`. The static reader fetches chapter files directly, so a hard refresh may be needed while a Pages deployment completes.
