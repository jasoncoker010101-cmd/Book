# Testing

## Commands

Unit and API tests:

```bash
npm test
```

Browser tests:

```bash
npm install
npx playwright install chromium
npm run test:e2e
```

If Playwright is installed outside this project, set `PLAYWRIGHT_MODULE` to its ESM entry point before `npm run test:e2e`.

The browser tests start the real Node server on an ephemeral port. They do not require a provider key.

## What the automated tests cover

### Unit tests

- The chapter parser preserves prose and reports the real chapter title.
- Paragraph indices are stable and start at zero.
- Scene breaks remain separate blocks.
- Every parsed paragraph appears in the original chapter file after whitespace normalization.
- The real chapter still has 91 paragraphs; the second still has 67.
- Retrieval ranks the real rooftop passage for a rooftop query.
- Tokenization removes punctuation and normalizes a simple plural.
- Before/after-scene intent is detected.
- Anchor context returns the correct earlier or later real passage IDs.
- Answer validation removes unsupported citations.
- A confirmation with no valid citation is converted to an unanswered answer.
- Malformed provider JSON raises a provider response error.
- The library exposes exactly the two current chapter files and 158 passages.

### API tests

These use a local HTTP test server as an upstream provider. It is a test double for transport behavior only; it is not a production AI response and is not used by the website.

- OpenAI, Anthropic, and Google adapters call their documented endpoint paths.
- Each adapter sends its own authentication header.
- Requested model names reach the upstream request.
- `/api/assistant` returns a grounded result with real citations and `meta` provider/model data.
- `/api/config` lists a model but does not contain the configured key.
- No configured provider returns HTTP 503 with an honest message.
- An upstream authentication rejection becomes HTTP 502 without the key in the response.
- Empty messages are rejected before a provider call.
- Disallowed origins are rejected.
- CORS and validation errors use structured error codes.
- Spoiler protection caps retrieval and prompt chapter titles to the reader's current chapter.

### Browser tests

These use Chromium against the real reading pages and real chapter files.

- Library summary shows one novel and two available chapters.
- Book page shows Gilded Fall and both chapter rows.
- A delayed chapter request exposes the loading state.
- The reader shows the real chapter title, first paragraph, last paragraph, and paragraph count.
- Next and previous navigation moves between real chapters.
- The last chapter marks next as unavailable.
- Font size and line spacing settings update reader CSS.
- Dark theme changes the rendered background.
- The chapter dialog lists both chapters.
- `jumpToCitation()` switches chapters and applies `.is-cited` to the cited paragraph.
- Reading progress is saved and the book page offers a resume link.
- Resume restores a scrolled reading position.
- The assistant opens with exactly “What may I help you with?”.
- With no provider configured, the assistant shows an honest notice and an honest error after sending.
- The assistant closes, sets `aria-hidden`, and returns to inert.
- Phone library and reader have no horizontal overflow.
- A 768×1024 tablet view has no horizontal overflow on the library, book, and reader pages.
- The assistant fits inside 390×844 and 768×1024 viewports and stays a compact sheet.
- The desktop assistant's docked reading column does not overlap the panel.
- Library favorites filter the collection and persist.
- Across-chapter search returns real paragraph results, the custom clear control empties the field, and a missing term reports no matches.
- Saved passages, chapter notes, bookmarks, and personal character notes survive a reload.
- Library statistics and recent reading appear after those actions.
- A chapter number that is not in the book shows the recoverable missing-chapter error.
- No page-level JavaScript exceptions occur in those flows.

Additional manual browser checks were run at 390 px, 768 px, and 1280 px in light and dark themes, covering the library, book page, reader, search dialog, notebook, and assistant. The pages had no page errors or console errors in those normal flows. With `prefers-reduced-motion: reduce`, computed animation durations collapse to `0.00001s` on the library and reader.

## What is not covered

- Live calls to OpenAI, Anthropic, or Google. No provider credentials were supplied, so a real external API connection has not been verified.
- Answer quality from a live language model. Retrieval and validation are tested; model judgment is not guaranteed.
- A deployed assistant host. No hosting service or subscription was purchased.
- Pixel-by-pixel visual snapshots. Screenshots were inspected at phone, tablet, and desktop widths, but no visual-diff baseline is stored.
- Multi-instance rate limiting. The limiter is in-memory per process.
- Accounts, cloud sync, uploads, comments, public profiles, and community features, which are not implemented.
- Generated canon character profiles, relationship graphs, or event timelines. The notebook character notes are manual reader notes.

Do not describe the local upstream test double as proof that a live provider works. It proves the adapter and server path, not the provider account, key, quota, or model access.
