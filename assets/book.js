import { loadLibraryIndex, loadBookBySlug, readerHref, ContentError } from "./data.js";
import { readProgress, getContinueTarget, chapterReadingState } from "./progress.js";
import { coverMarkup, escapeHTML, formatPercent, progressMarkup } from "./render.js";
import { setReaderContext } from "./context.js";

const main = document.querySelector("#main");

function chapterRows(book, progress) {
  return book.chapters.map((chapter, index) => {
    const state = chapterReadingState(book, progress, chapter);
    const stateLabel = state === "read" ? "Read" : state === "reading" ? "Reading" : "";
    const title = chapter.title || `Chapter ${chapter.number}`;
    return `
      <li>
        <a class="chapter-row" href="${escapeHTML(readerHref(book, chapter))}">
          <span class="chapter-number">${String(index + 1).padStart(2, "0")}</span>
          <span class="chapter-copy">
            <span class="chapter-label">Chapter ${chapter.number}</span>
            <span class="chapter-title">${escapeHTML(title)}</span>
          </span>
          <span class="chapter-state ${state}">${stateLabel}</span>
          <svg class="chapter-arrow" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M4 10h11M11 5l5 5-5 5"></path>
          </svg>
        </a>
      </li>
    `;
  }).join("");
}

function renderBook(book) {
  const progress = readProgress(book.slug, book);
  const target = getContinueTarget(book, progress);
  const started = target.started;
  const primaryHref = readerHref(book, target.chapter, {
    resume: started && !target.finished
  });
  const primaryLabel = target.finished
    ? "Read again"
    : started
      ? "Continue reading"
      : "Start reading";
  const primaryMeta = target.finished
    ? "You reached the latest chapter"
    : started
      ? `Chapter ${target.chapter.number} · ${formatPercent(target.percent)}`
      : `Chapter ${book.chapters[0].number}`;

  const secondary = started && !target.finished
    ? `<a class="button button-quiet" href="${escapeHTML(readerHref(book, book.chapters[0]))}">Start from the beginning</a>`
    : "";

  const progressPanel = started
    ? `
      <section class="book-progress-panel" aria-label="Your reading progress">
        <div class="book-progress-heading">
          <span>Reading progress</span>
          <span>${formatPercent(target.percent)}</span>
        </div>
        ${progressMarkup(target.percent, `${book.title} reading progress`)}
        <p>${target.finished
          ? "You have reached the end of the available chapters."
          : `Continue at Chapter ${target.chapter.number} · ${escapeHTML(target.chapter.title || "")}`}</p>
      </section>
    `
    : "";

  const metaParts = [];
  if (book.genre) metaParts.push(escapeHTML(book.genre));
  metaParts.push(`${book.chapters.length} chapter${book.chapters.length === 1 ? "" : "s"}`);

  main.innerHTML = `
    <div class="book-page">
      <nav class="breadcrumb" aria-label="Breadcrumb">
        <a href="./">Library</a>
        <span aria-hidden="true">/</span>
        <span aria-current="page">${escapeHTML(book.title)}</span>
      </nav>

      <section class="book-hero" aria-labelledby="book-title">
        ${coverMarkup(book, { className: "book-cover-large" })}
        <div class="book-hero-copy">
          <p class="book-eyebrow">${metaParts.join(" · ")}</p>
          <h1 id="book-title">${escapeHTML(book.title)}</h1>
          ${book.description ? `<p class="book-description">${escapeHTML(book.description)}</p>` : ""}
          <div class="book-actions">
            <a class="button button-primary" id="continue-reading" href="${escapeHTML(primaryHref)}">
              <span>${primaryLabel}</span>
              <span class="button-meta">${primaryMeta}</span>
            </a>
            ${secondary}
          </div>
          ${progressPanel}
        </div>
      </section>

      <section class="chapters-section" aria-labelledby="chapters-heading">
        <div class="section-heading">
          <h2 id="chapters-heading">Chapters</h2>
          <span>${book.chapters.length}</span>
        </div>
        <ol class="chapter-list">
          ${chapterRows(book, progress)}
        </ol>
      </section>

      <p class="back-library"><a href="./">Back to library</a></p>
    </div>
  `;

  document.title = `${book.title} — novel`;
  setReaderContext({
    novel: book.slug,
    novelTitle: book.title,
    chapterNumber: null,
    chapterTitle: null,
    paragraphIndex: null
  });
}

function renderError(error) {
  const missing = error instanceof ContentError && error.kind === "missing";
  main.innerHTML = `
    <div class="book-page">
      <nav class="breadcrumb" aria-label="Breadcrumb"><a href="./">Library</a></nav>
      <div class="state-block state-block-page" role="alert">
        <p class="book-eyebrow">${missing ? "Book not found" : "Loading error"}</p>
        <h1>${missing ? "This novel is not in the library." : "This novel could not be loaded."}</h1>
        <p>${escapeHTML(error?.message || "Please try again.")}</p>
        <div class="state-actions">
          <button class="button" type="button" id="book-retry">Try again</button>
          <a class="button button-quiet" href="./">Back to library</a>
        </div>
      </div>
    </div>
  `;
  document.title = "Book unavailable — novel";
  document.querySelector("#book-retry")?.addEventListener("click", load);
}

async function load() {
  if (!main) return;
  main.innerHTML = `
    <div class="book-page" aria-busy="true">
      <div class="book-hero book-hero-skeleton" aria-hidden="true">
        <div class="skeleton-cover"></div>
        <div class="skeleton-lines">
          <span></span><span></span><span></span><span></span>
        </div>
      </div>
      <div class="chapter-list-skeleton" aria-hidden="true">
        <span></span><span></span><span></span>
      </div>
    </div>
  `;

  try {
    const params = new URLSearchParams(location.search);
    const requested = params.get("novel");
    let slug = requested;
    if (!slug) {
      const index = await loadLibraryIndex();
      slug = index.novels[0]?.slug || "";
    }
    if (!slug) throw new ContentError("The library does not contain any novels yet.");
    const book = await loadBookBySlug(slug);
    renderBook(book);
  } catch (error) {
    renderError(error);
  }
}

load();
