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

The browser tests start the real Node server on an ephemeral port with a temporary import library. They do not require a provider key and do not write into the real novel folders.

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

### Importer unit tests

- Markdown metadata, unusual heading forms, chapter order, duplicate text, missing number ranges, and unidentified sections.
- Manual title, number, and inclusion corrections; book metadata corrections; save of a new novel.
- Batch files named by chapter number and title.
- EPUB, PDF, DOCX, and ZIP extraction. The PDF fixture is a generated text PDF.
- JSON and CSV reading-app exports.
- Public HTML import through a local HTTP test double, plus refusal of a payment-required response.
- Unsupported files, invalid input, token authorization errors, provider unavailable, and target library listing.
- Appending to a copy of Gilded Fall without changing the copied existing chapter prose or the real chapter files.
- Real chapter SHA-256 values remain unchanged.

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
- `/api/import/providers` reports formats and provider status without a token.
- `/api/import/preview` and `/api/import/save` handle multipart/JSON input and reject tokenless or remote writes as configured.
- `/api/import/library` lists server library targets and requires the configured token.
- A provider descriptor marked unavailable is not reported as a working connection.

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
- The importer at 820 px accepts a Markdown file, shows two selected chapters in preview, saves a new novel, and the server library contains the new book and chapter files.
- The importer has no horizontal overflow and produces no page-level JavaScript errors in that flow.
- With `/api/import/providers` unavailable, the importer reports no writable import server, disables Preview, and does not show a preview panel.

Additional manual browser checks were run at 390 px, 768 px, and 1280 px in light and dark themes, covering the library, book page, reader, search dialog, notebook, and assistant. The pages had no page errors or console errors in those normal flows. With `prefers-reduced-motion: reduce`, computed animation durations collapse to `0.00001s` on the library and reader.

## What is not covered

- Live calls to OpenAI, Anthropic, or Google. No provider credentials were supplied, so a real external API connection has not been verified.
- A live import from a third-party reading website. Web extraction is tested against a local HTTP test double, not a specific site's current markup, anti-automation behavior, or terms.
- Official reading-app account APIs or OAuth. No authorized app integration or credentials were supplied.
- Scanned PDF OCR. The PDF test uses a generated text PDF.
- Byte-identical reproduction of source formatting. Binary formats are extracted and normalized to Markdown; tests check extracted prose and library integration, not fonts, images, or page layout.
- Imports with multiple server instances writing the same library. Saves are serialized only inside one process.
- A production Docker deployment. The Dockerfile is checked as source, but no hosted service or paid infrastructure was provisioned.
- Answer quality from a live language model. Retrieval and validation are tested; model judgment is not guaranteed.
- A deployed assistant host. No hosting service or subscription was purchased.
- Pixel-by-pixel visual snapshots. Screenshots were inspected at phone, tablet, and desktop widths, but no visual-diff baseline is stored.
- Multi-instance rate limiting. The limiter is in-memory per process.
- Accounts, cloud sync, comments, public profiles, and community features, which are not implemented.
- A deployed importer on GitHub Pages. Pages is static and cannot persist imports; the browser test verifies the honest no-server state there instead.
- Generated canon character profiles, relationship graphs, or event timelines. The notebook character notes are manual reader notes.

Do not describe the local upstream test double as proof that a live provider or third-party website works. It proves the adapter and local path, not a provider account, key, quota, model access, website terms, or current markup.
