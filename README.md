# Bookroom

A monochrome, responsive reading platform for the novels in this repository, with a grounded book assistant that runs on a separate Node service.

The reading site works on GitHub Pages without a backend. The assistant needs the included Node server and at least one provider API key. Keys stay on that server and are never sent to the browser by this project.

## What is here

- `index.html` — library
- `book.html?novel=gilded-fall` — book details and chapter list
- `reader.html?novel=gilded-fall&chapter=1` — reader
- `novels/` — novel metadata, unchanged chapter prose, and optional reference files
- `server/` — static file server plus `/api/config`, `/api/health`, and `/api/assistant`
- `shared/` — the Markdown parser shared by the reader and assistant
- `test/` — unit, API, and Playwright browser tests

## Run locally

Node 20 or newer is required. The server has no runtime npm dependencies.

```bash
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

See [docs/TESTING.md](docs/TESTING.md) for the exact coverage and limitations.

## Deploy

### Reading site on GitHub Pages

The site is static. Push to `main`; the existing Pages workflow or branch deployment publishes `index.html`, `book.html`, `reader.html`, `assets/`, and `novels/`.

### Assistant service

GitHub Pages cannot keep API keys secret. Host the Node server on a service that supports private environment variables, then point the frontend at it in `assets/config.js`:

```js
window.BOOKROOM_CONFIG = {
  assistantApiBase: "https://your-assistant.example.com"
};
```

Set `ALLOWED_ORIGINS` on that service to the Pages origin. The browser never receives a provider key.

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
