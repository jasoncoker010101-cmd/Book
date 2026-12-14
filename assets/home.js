import { loadAllBooks, readerHref } from "./data.js";
import { readProgress, getContinueTarget, getChapterPosition } from "./progress.js";
import { coverMarkup, escapeHTML, formatPercent, progressMarkup } from "./render.js";
import {
  aggregateReadingStats,
  formatDuration,
  formatWhen,
  historyFor,
  isFavorite,
  toggleFavorite
} from "./platform-state.js";

const list = document.querySelector("#library-list");
const summary = document.querySelector("#library-summary");
const countNode = document.querySelector("#library-count");
const statsNode = document.querySelector("#library-stats");
const continueSection = document.querySelector("#continue-section");
const continueList = document.querySelector("#continue-list");
const activitySection = document.querySelector("#activity-section");
const activityList = document.querySelector("#activity-list");

let books = [];
let filter = "all";

function chaptersFinished(book, progress) {
  return book.chapters.reduce((total, chapter, index) => {
    const position = getChapterPosition(progress, chapter.number);
    const finished = position.completed ||
      (index === book.chapters.length - 1 && position.fraction >= 0.97);
    return total + (finished ? 1 : 0);
  }, 0);
}

function favoriteButton(book) {
  const favorite = isFavorite(book.slug);
  return `
    <button class="favorite-button${favorite ? " is-favorite" : ""}" type="button"
      data-favorite="${escapeHTML(book.slug)}" aria-pressed="${favorite}"
      aria-label="${favorite ? "Remove" : "Add"} ${escapeHTML(book.title)} ${favorite ? "from" : "to"} favorites"
      title="${favorite ? "Remove from favorites" : "Add to favorites"}">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3.8l2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8 2.5-5z"></path>
      </svg>
    </button>
  `;
}

function bookCard(book, index) {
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
        ${progressMarkup(target.percent, `${escapeHTML(book.title)} reading progress`)}
        <span>${progressText}</span>
      </div>
    `
    : `<p class="book-card-state">${progressText}</p>`;

  return `
    <article class="book-card${isFavorite(book.slug) ? " is-favorite" : ""}" style="--card-i:${Math.min(index, 7)}">
      ${favoriteButton(book)}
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

function continueCard(book, target) {
  const chapterTitle = target.chapter?.title || `Chapter ${target.chapter?.number || 1}`;
  const href = readerHref(book, target.chapter, {
    resume: target.started && !target.finished,
    paragraph: target.anchorParagraph
  });
  return `
    <a class="continue-card" href="${escapeHTML(href)}">
      ${coverMarkup(book, { className: "continue-cover" })}
      <span class="continue-copy">
        <span class="continue-label">${target.finished ? "Read again" : "Pick up where you stopped"}</span>
        <span class="continue-title">${escapeHTML(book.title)}</span>
        <span class="continue-chapter">Chapter ${target.chapter.number} · ${escapeHTML(chapterTitle)}</span>
        <span class="continue-progress">
          ${progressMarkup(target.percent, `${escapeHTML(book.title)} reading progress`)}
          <span>${formatPercent(target.percent)}</span>
        </span>
      </span>
      <span class="continue-arrow" aria-hidden="true">
        <svg viewBox="0 0 22 22"><path d="M5 11h12M12 6l5 5-5 5"></path></svg>
      </span>
    </a>
  `;
}

function emptyState(message, detail) {
  return `
    <div class="library-empty">
      <p class="library-empty-title">${escapeHTML(message)}</p>
      <p>${escapeHTML(detail)}</p>
    </div>
  `;
}

function filteredBooks() {
  if (filter === "favorites") return books.filter(book => isFavorite(book.slug));
  if (filter === "reading") {
    return books.filter(book => {
      const target = getContinueTarget(book, readProgress(book.slug, book));
      return target.started && !target.finished;
    });
  }
  return books;
}

function renderLibrary() {
  if (!list) return;
  const visible = filteredBooks();
  if (countNode) {
    countNode.textContent = `${visible.length} title${visible.length === 1 ? "" : "s"}`;
  }
  if (!visible.length) {
    if (filter === "favorites") {
      list.innerHTML = emptyState("No favorites yet.", "Use the star on a book to keep it close.");
    } else if (filter === "reading") {
      list.innerHTML = emptyState("Nothing in progress.", "Open a book and your current read will appear here.");
    } else {
      list.innerHTML = emptyState("The library is empty.", "Novels added to the repository will appear here.");
    }
    return;
  }
  list.innerHTML = visible.map(bookCard).join("");
}

function renderContinue() {
  if (!continueSection || !continueList) return;
  const started = books
    .map(book => ({ book, target: getContinueTarget(book, readProgress(book.slug, book)) }))
    .filter(item => item.target.started && item.target.chapter)
    .sort((a, b) => {
      const aProgress = readProgress(a.book.slug, a.book).updatedAt;
      const bProgress = readProgress(b.book.slug, b.book).updatedAt;
      return bProgress - aProgress;
    })
    .slice(0, 2);

  continueSection.hidden = !started.length;
  continueList.innerHTML = started.map(item => continueCard(item.book, item.target)).join("");
}

function renderStats() {
  if (!statsNode) return;
  const stats = aggregateReadingStats(books.map(book => book.slug));
  const chapterCount = books.reduce((total, book) => {
    return total + chaptersFinished(book, readProgress(book.slug, book));
  }, 0);
  const hasActivity = stats.seconds > 0 || stats.sessions > 0 || stats.days.length > 0 || chapterCount > 0;
  statsNode.hidden = !hasActivity;
  if (!hasActivity) return;
  const time = statsNode.querySelector('[data-stat="time"]');
  const chapters = statsNode.querySelector('[data-stat="chapters"]');
  const streak = statsNode.querySelector('[data-stat="streak"]');
  if (time) time.textContent = formatDuration(stats.seconds);
  if (chapters) chapters.textContent = String(chapterCount);
  if (streak) streak.textContent = `${stats.streak} day${stats.streak === 1 ? "" : "s"}`;
}

function renderActivity() {
  if (!activitySection || !activityList) return;
  const bySlug = new Map(books.map(book => [book.slug, book]));
  const rows = historyFor(null, 6)
    .map(item => ({ ...item, book: bySlug.get(item.slug) }))
    .filter(item => item.book);

  activitySection.hidden = !rows.length;
  activityList.innerHTML = rows.map(item => {
    const chapter = item.book.chapters.find(chapter => chapter.number === item.chapterNumber);
    if (!chapter) return "";
    return `
      <li>
        <a class="activity-row" href="${escapeHTML(readerHref(item.book, chapter))}">
          <span class="activity-copy">
            <span class="activity-book">${escapeHTML(item.book.title)}</span>
            <span class="activity-chapter">Chapter ${chapter.number} · ${escapeHTML(item.chapterTitle || chapter.title || "")}</span>
          </span>
          <span class="activity-when">${escapeHTML(formatWhen(item.at))}</span>
          <svg viewBox="0 0 18 18" aria-hidden="true"><path d="M4 9h10M9.5 4.5L14 9l-4.5 4.5"></path></svg>
        </a>
      </li>
    `;
  }).join("");
}

function renderAll() {
  renderLibrary();
  renderContinue();
  renderStats();
  renderActivity();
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

function bindFilters() {
  for (const button of document.querySelectorAll("[data-library-filter]")) {
    button.addEventListener("click", () => {
      filter = button.dataset.libraryFilter || "all";
      for (const item of document.querySelectorAll("[data-library-filter]")) {
        const selected = item === button;
        item.classList.toggle("is-selected", selected);
        item.setAttribute("aria-pressed", String(selected));
      }
      renderLibrary();
    });
  }

  list?.addEventListener("click", event => {
    const button = event.target.closest("[data-favorite]");
    if (!button) return;
    event.preventDefault();
    const slug = button.dataset.favorite;
    toggleFavorite(slug);
    renderAll();
    const replacement = document.querySelector(`[data-favorite="${CSS.escape(slug)}"]`);
    replacement?.focus({ preventScroll: true });
  });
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
    books = await loadAllBooks();
    const chapterCount = books.reduce((total, book) => total + book.chapters.length, 0);
    summary.textContent =
      `${books.length} novel${books.length === 1 ? "" : "s"} · ` +
      `${chapterCount} chapter${chapterCount === 1 ? "" : "s"} available`;
    renderAll();
  } catch (error) {
    showError(error);
  }
}

bindFilters();
load();
