import { loadAllBooks } from "./data.js";
import { readProgress, getContinueTarget } from "./progress.js";
import { coverMarkup, escapeHTML, formatPercent, progressMarkup } from "./render.js";

const list = document.querySelector("#library-list");
const summary = document.querySelector("#library-summary");

function bookCard(book) {
  const progress = readProgress(book.slug, book);
  const target = getContinueTarget(book, progress);
  const genre = book.genre ? `${escapeHTML(book.genre)} · ` : "";
  const progressText = target.finished
    ? "Finished"
    : target.started
      ? `Continue · ${formatPercent(target.percent)}`
      : "Not started";
  const progressBlock = target.started
    ? `
      <div class="book-card-progress">
        ${progressMarkup(target.percent, `${book.title} reading progress`)}
        <span>${progressText}</span>
      </div>
    `
    : `<p class="book-card-state">${progressText}</p>`;

  return `
    <article class="book-card">
      <a class="book-card-link" href="book.html?novel=${encodeURIComponent(book.slug)}">
        ${coverMarkup(book)}
        <div class="book-card-copy">
          <p class="book-card-meta">${genre}${book.chapters.length} chapter${book.chapters.length === 1 ? "" : "s"}</p>
          <h2>${escapeHTML(book.title)}</h2>
          ${book.description ? `<p class="book-card-description">${escapeHTML(book.description)}</p>` : ""}
          ${progressBlock}
        </div>
      </a>
    </article>
  `;
}

function showError(error) {
  if (!list || !summary) return;
  summary.textContent = "The library could not be loaded.";
  list.innerHTML = `
    <div class="state-block" role="alert">
      <h2>Library unavailable</h2>
      <p>${escapeHTML(error?.message || "The library could not be loaded.")}</p>
      <button class="button" type="button" id="library-retry">Try again</button>
    </div>
  `;
  document.querySelector("#library-retry")?.addEventListener("click", load);
}

async function load() {
  if (!list || !summary) return;
  summary.textContent = "Loading books…";
  list.innerHTML = `
    <div class="book-card book-card-skeleton" aria-hidden="true">
      <div class="skeleton-cover"></div>
      <div class="skeleton-lines">
        <span></span><span></span><span></span>
      </div>
    </div>
  `;

  try {
    const books = await loadAllBooks();
    const chapterCount = books.reduce((total, book) => total + book.chapters.length, 0);
    summary.textContent =
      `${books.length} novel${books.length === 1 ? "" : "s"} · ` +
      `${chapterCount} chapter${chapterCount === 1 ? "" : "s"} available`;
    list.innerHTML = books.map(bookCard).join("");
  } catch (error) {
    showError(error);
  }
}

load();
