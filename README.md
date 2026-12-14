# Book Library

A personal library and reading website for the author's novels.

## Books

- [Gilded Fall](novels/gilded-fall/README.md) — in progress

## Content rules

- Original chapter prose is preserved as supplied by the author.
- Lore and reference notes must distinguish confirmed details, developing ideas, speculation, and unresolved questions.
- Do not change chapter prose unless the author explicitly requests an edit.

## Reading website

The Bookroom website is a responsive, static reader built for GitHub Pages.

- Open `index.html` for the library.
- Open `reader.html` for Gilded Fall.
- Chapter files remain in `novels/gilded-fall/chapters/`.
- Reading progress and theme preference are stored locally in the reader's browser.
- The ✳ book assistant currently performs exact-text searches across the available chapters. It does not call an AI model yet.

### Enable the live website

In the repository's **Settings → Pages**, set the build and deployment source to **GitHub Actions**. The workflow in `.github/workflows/deploy-pages.yml` will then publish the site after pushes to `main`.

GitHub Pages is a static host. A future AI assistant that calls OpenAI, Anthropic, or Google must use a separate server-side service so API keys are never placed in public browser code.
