# Bookroom

A monochrome, responsive reading platform for the novels in this repository, with a grounded book assistant that runs on a separate Node service.

The reading site works on GitHub Pages without a backend. The assistant needs the included Node server and at least one provider API key. The universal importer also needs that Node server with a writable `novels/` directory; GitHub Pages cannot save imported chapters. Keys and import tokens stay on the server or in the reader's browser session, never in committed frontend files.

## What is here

- `index.html` — library
- `book.html?novel=gilded-fall` — book details and chapter list
- `reader.html?novel=gilded-fall&chapter=1` — reader
- `import.html` — universal novel importer with preview and manual corrections
- `novels/` — novel metadata, unchanged chapter prose, and optional reference files
- `server/` — static file server, assistant API, and importer API
- `server/importers/` — upload, web, export, detection, provider, and save modules
- `shared/` — the Markdown parser shared by the reader and assistant
- `assets/platform-state.js` — local favorites, reading history, reading time, notes, passages, and bookmarks
- `assets/reader-tools.js` — across-chapter search, saved passages, bookmarks, notes, and fullscreen
- `test/` — unit, API, and Playwright browser tests

## Reader platform

The reading experience now includes:

- Continue reading, favorites, reading filters, reading statistics, and recent history on the library page.
- A book page with progress, reading time, favorite control, and a private notes summary.
- Across-chapter search that loads the real chapter files and jumps to the matching paragraph.
- Saved passages, bookmarks, private chapter notes, and personal character notes in the reader.
- Fullscreen, reading settings, themes, chapter navigation, and a compact assistant.
- Optional spoiler protection for assistant retrieval, on by default.

These personal features use browser `localStorage`. There are no accounts or cloud sync, so favorites, notes, and statistics do not move between browsers or between `localhost` and the GitHub Pages origin. Reader notes are private annotations; they are not canon profiles and are not sent to the assistant.

## Run locally

Node 20 or newer is required. Install the runtime dependencies (JSZip and PDF.js are used by the importer):

```bash
npm install
cp .env.example .env
npm start
```

Open <http://localhost:8787>. Reading works with no API key. The assistant reports that no provider is configured instead of producing a fake answer.

To enable assistant answers, put one or more keys in `.env`:

```dotenv
OPENAI_API_KEY=your_key_here
ANTHROPIC_API_KEY=your_key_here
GOOGLE_API_KEY=your_key_here
```

Only configure providers you actually have keys for. Restart the server after changing `.env`.

## Import books

Open <http://localhost:8787/import.html> while the Node server is running. The importer previews every detected chapter before anything is saved.

Working server-side import paths:

- EPUB, PDF, DOCX, TXT, Markdown, and ZIP uploads.
- Batch uploads of individual chapter files.
- Public server-rendered HTML or plain-text pages, one address per chapter.
- User-supplied reading-app JSON or CSV exports.
- New novels and additional chapters for an existing novel.

The preview shows detected title and author, chapter numbers and titles, order, missing number ranges, duplicate text, and sections without a reliable heading. Book details, chapter numbers, titles, and inclusion can be corrected before saving. Existing chapter files are not rewritten when chapters are appended.

Import limits and provider status:

- Official reading-app account APIs are not configured. They need a provider-specific authorized integration and server credentials. Use an export until such an integration exists.
- Sign-in, paywalls, DRM, JavaScript-only pages, and scanned PDFs without text are not bypassed. The importer reports these instead.
- Imported text is stored as Markdown chapter files. Prose is carried across as supplied text, but original fonts, images, page layout, and some formatting are normalized.
- Imported chapters are written to `novels/` and the running library cache is refreshed, so the reader and assistant retrieval see them without a code change.

Static GitHub Pages cannot save imports. The importer page explains that no writable server answered instead of pretending a save succeeded. Pointing `importApiBase` at a separate Node server saves to that server's library, but the Pages reader still cannot fetch those new files. For imports that are readable immediately, host the reading pages and importer on the same Node server with persistent storage.

## Test

```bash
npm test
```

Browser tests need Playwright and a Chromium binary:

```bash
npm install --save-dev playwright
npx playwright install chromium
npm run test:e2e
```

Coverage includes the import formats, chapter detection and ordering, duplicate and missing detection, web and export imports, preview corrections, saving new and additional chapters, library/retrieval integration, token checks, the importer tablet flow, the assistant's missing-provider behavior, and existing reading pages. See [docs/TESTING.md](docs/TESTING.md) for exact coverage and limitations.

## Deploy

### Reading site on GitHub Pages

The site is static. Push to `main`; the existing Pages workflow or branch deployment publishes `index.html`, `book.html`, `reader.html`, `import.html`, `assets/`, and `novels/`.

GitHub Pages cannot save imported novels. On Pages, `import.html` reports that no writable import server answered. The reading pages and existing novels still work.

### Assistant service

GitHub Pages cannot keep API keys secret. Host the Node server on a service that supports private environment variables, then point the frontend at it in `assets/config.js`:

```js
window.BOOKROOM_CONFIG = {
  assistantApiBase: "https://your-assistant.example.com"
};
```

Set `ALLOWED_ORIGINS` on that service to the Pages origin. The browser never receives a provider key.

For imports through a separately hosted Node service, set both bases in `assets/config.js`:

```js
window.BOOKROOM_CONFIG = {
  assistantApiBase: "https://your-assistant.example.com",
  importApiBase: "https://your-assistant.example.com"
};
```

Set a long random `IMPORT_TOKEN` on that service. The importer asks for it and keeps it only in that browser tab's session storage. The service also needs a persistent writable volume for `novels/`; ephemeral container storage loses imports when the container is replaced. Do not expose the importer server without the token unless you intentionally want same-machine writes only. If the reading pages remain on Pages, imports saved on the API host are not served by those Pages.

A `Dockerfile` is included. No subscription, credit, or hosting has been purchased for you; you must choose and pay for a host if you want the assistant online.

## Documentation

- [Setup and deployment](docs/SETUP.md)
- [Adding novels, chapters, and lore](docs/NOVEL_DATA.md)
- [Architecture and security](docs/ARCHITECTURE.md)
- [Testing](docs/TESTING.md)

## Content rules

- Chapter prose is preserved as supplied.
- Do not rewrite, summarize, or remove chapter text unless the author explicitly asks.
- Reference notes and speculation are not confirmed story events.
- The assistant is instructed to say when the available files do not answer a question.
