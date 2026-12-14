import { parseMarkdown } from "../shared/markdown.js";
import { fetchChapterText, readerHref } from "./data.js";
import { escapeHTML } from "./render.js";
import {
  addBookmark,
  addCharacterNote,
  addSavedPassage,
  annotationCounts,
  annotationsFor,
  removeBookmark,
  removeCharacterNote,
  removeSavedPassage,
  saveChapterNote,
  updateSavedPassageNote
} from "./platform-state.js";

const searchCache = new Map();
let initialised = false;
let activeNotebookTab = "notes";
let pendingSelection = null;
let selectionTimer = null;
let searchTimer = null;
let searchToken = 0;

function readerAPI() {
  return window.BookroomReader || null;
}

function stateContext() {
  return readerAPI()?.getState?.() || { book: null, chapters: [], currentChapter: null };
}

function currentSlug() {
  return stateContext().book?.slug || null;
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalise(value) {
  return String(value || "").toLowerCase();
}

function injectToolsMarkup() {
  const actions = document.querySelector(".reader-actions");
  const settingsToggle = document.querySelector("#settings-toggle");
  if (actions && settingsToggle && !document.querySelector("#search-toggle")) {
    const fragment = document.createElement("div");
    fragment.innerHTML = `
      <button class="icon-button tool-button" id="search-toggle" type="button"
        aria-label="Search this novel" title="Search this novel" aria-haspopup="dialog"
        aria-controls="search-dialog">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="10.5" cy="10.5" r="6.3"></circle>
          <path d="M15.2 15.2L21 21"></path>
        </svg>
      </button>
      <button class="icon-button tool-button tool-notebook" id="notebook-toggle" type="button"
        aria-label="Open notebook" title="Notebook" aria-haspopup="dialog"
        aria-controls="notebook-dialog">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6.4 4.5h11.2v15.2l-5.6-3.3-5.6 3.3V4.5z"></path>
        </svg>
        <span class="tool-badge" id="notebook-badge" hidden>0</span>
      </button>
      <button class="icon-button tool-button tool-fullscreen" id="fullscreen-toggle" type="button"
        aria-label="Enter fullscreen" title="Fullscreen" aria-pressed="false">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"></path>
        </svg>
      </button>
    `;
    while (fragment.firstElementChild) {
      actions.insertBefore(fragment.firstElementChild, settingsToggle);
    }
  }

  const settingsBody = document.querySelector(".settings-body");
  if (settingsBody && !document.querySelector("#fullscreen-settings")) {
    const row = document.createElement("div");
    row.className = "settings-group fullscreen-setting";
    row.innerHTML = `
      <div class="settings-label-row"><span class="settings-label">Fullscreen</span></div>
      <button class="button button-quiet fullscreen-setting-button" id="fullscreen-settings" type="button">
        Enter fullscreen
      </button>
    `;
    const footer = settingsBody.querySelector(".settings-footer");
    settingsBody.insertBefore(row, footer || null);
  }

  if (!document.querySelector("#search-dialog")) {
    const holder = document.createElement("div");
    holder.innerHTML = `
      <dialog class="sheet-dialog tool-dialog" id="search-dialog" aria-labelledby="search-dialog-title">
        <div class="dialog-panel tool-panel search-panel">
          <header class="dialog-head">
            <div>
              <p class="eyebrow">Find in book</p>
              <h2 id="search-dialog-title">Search every chapter</h2>
              <p class="dialog-subtitle" id="search-book-title"></p>
            </div>
            <button class="icon-button dialog-close" type="button" data-tool-close aria-label="Close search">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>
            </button>
          </header>
          <div class="tool-search-field">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.3"></circle><path d="M15.2 15.2L21 21"></path></svg>
            <label class="sr-only" for="novel-search">Search this novel</label>
            <input id="novel-search" type="search" autocomplete="off" spellcheck="false"
              placeholder="Search every chapter…">
            <button class="search-clear" id="search-clear" type="button" aria-label="Clear search" hidden>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>
            </button>
          </div>
          <div class="dialog-body tool-panel-body">
            <p class="tool-status" id="search-status" role="status">Type at least two characters.</p>
            <ol class="search-results" id="search-results"></ol>
          </div>
        </div>
      </dialog>

      <dialog class="sheet-dialog tool-dialog" id="notebook-dialog" aria-labelledby="notebook-dialog-title">
        <div class="dialog-panel tool-panel notebook-panel">
          <header class="dialog-head">
            <div>
              <p class="eyebrow">On this device</p>
              <h2 id="notebook-dialog-title">Notebook</h2>
              <p class="dialog-subtitle" id="notebook-book-title"></p>
            </div>
            <div class="dialog-head-actions">
              <button class="icon-button" id="bookmark-current" type="button"
                aria-label="Bookmark this spot" title="Bookmark this spot">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6.4 4.5h11.2v15.2l-5.6-3.3-5.6 3.3V4.5z"></path>
                </svg>
              </button>
              <button class="icon-button dialog-close" type="button" data-tool-close aria-label="Close notebook">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>
              </button>
            </div>
          </header>

          <div class="notebook-tabs" role="tablist" aria-label="Notebook sections">
            <button type="button" role="tab" id="tab-notes" aria-controls="panel-notes"
              aria-selected="true" data-notebook-tab="notes">Note</button>
            <button type="button" role="tab" id="tab-saved" aria-controls="panel-saved"
              aria-selected="false" data-notebook-tab="saved">Saved</button>
            <button type="button" role="tab" id="tab-bookmarks" aria-controls="panel-bookmarks"
              aria-selected="false" data-notebook-tab="bookmarks">Bookmarks</button>
            <button type="button" role="tab" id="tab-characters" aria-controls="panel-characters"
              aria-selected="false" data-notebook-tab="characters">Characters</button>
          </div>

          <div class="dialog-body notebook-body">
            <section class="notebook-section" id="panel-notes" role="tabpanel" aria-labelledby="tab-notes">
              <div class="notebook-section-head">
                <h3>Chapter note</h3>
                <span id="chapter-note-label"></span>
              </div>
              <label class="sr-only" for="chapter-note">Note for this chapter</label>
              <textarea class="notebook-textarea" id="chapter-note" rows="7"
                placeholder="Write a private note about this chapter…"></textarea>
              <div class="notebook-foot">
                <span id="chapter-note-status" role="status"></span>
                <span class="local-note">Saved in this browser only</span>
              </div>
            </section>

            <section class="notebook-section" id="panel-saved" role="tabpanel" aria-labelledby="tab-saved" hidden>
              <div class="notebook-section-head">
                <h3>Saved passages</h3>
                <span>Select text in a chapter to save it</span>
              </div>
              <p class="tool-status" id="saved-empty">No saved passages yet.</p>
              <ol class="saved-list" id="saved-list"></ol>
            </section>

            <section class="notebook-section" id="panel-bookmarks" role="tabpanel" aria-labelledby="tab-bookmarks" hidden>
              <div class="notebook-section-head">
                <h3>Bookmarks</h3>
                <span>Use the bookmark control above</span>
              </div>
              <p class="tool-status" id="bookmarks-empty">No bookmarks yet.</p>
              <ol class="bookmark-list" id="bookmark-list"></ol>
            </section>

            <section class="notebook-section" id="panel-characters" role="tabpanel" aria-labelledby="tab-characters" hidden>
              <div class="notebook-section-head">
                <h3>Character notes</h3>
                <span>Your own notes, not generated profiles</span>
              </div>
              <form class="character-form" id="character-form">
                <label class="tool-field">
                  <span>Name</span>
                  <input id="character-name" type="text" maxlength="120" autocomplete="off"
                    placeholder="Character name">
                </label>
                <label class="tool-field">
                  <span>Note</span>
                  <textarea id="character-note" rows="3" maxlength="6000"
                    placeholder="What you want to remember…"></textarea>
                </label>
                <button class="button button-quiet" type="submit">Add note</button>
              </form>
              <p class="tool-status" id="characters-empty">No character notes yet.</p>
              <ol class="character-list" id="character-list"></ol>
            </section>
          </div>
        </div>
      </dialog>

      <div class="selection-toolbar" id="selection-toolbar" hidden>
        <button type="button" class="selection-save" id="save-selection">Save passage</button>
        <button type="button" class="selection-dismiss" id="dismiss-selection" aria-label="Dismiss save passage">
          <svg viewBox="0 0 18 18" aria-hidden="true"><path d="M4 4l10 10M14 4L4 14"></path></svg>
        </button>
      </div>
    `;
    while (holder.firstElementChild) {
      document.body.append(holder.firstElementChild);
    }
  }
}

function openDialog(dialog, opener) {
  if (!dialog || dialog.open) return;
  dialog._toolOpener = opener || document.activeElement;
  dialog.classList.remove("is-closing");
  dialog.showModal();
}

function closeDialog(dialog) {
  if (!dialog?.open || dialog.classList.contains("is-closing")) return;
  dialog.classList.add("is-closing");
  window.setTimeout(() => {
    if (dialog.open) dialog.close();
    dialog.classList.remove("is-closing");
    if (dialog._toolOpener?.focus) dialog._toolOpener.focus();
  }, 150);
}

function updateNotebookBadge() {
  const badge = document.querySelector("#notebook-badge");
  const slug = currentSlug();
  if (!badge || !slug) return;
  const counts = annotationCounts(slug);
  badge.textContent = String(counts.total);
  badge.hidden = counts.total === 0;
}

function selectNotebookTab(name) {
  activeNotebookTab = name;
  for (const tab of document.querySelectorAll("[data-notebook-tab]")) {
    const selected = tab.dataset.notebookTab === name;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  for (const panel of document.querySelectorAll("[data-notebook-panel], .notebook-section")) {
    panel.hidden = panel.id !== `panel-${name}`;
  }
}

function renderSavedList() {
  const list = document.querySelector("#saved-list");
  const empty = document.querySelector("#saved-empty");
  const slug = currentSlug();
  if (!list || !empty || !slug) return;
  const { book } = stateContext();
  const items = [...annotationsFor(slug).saved].reverse();
  empty.hidden = items.length > 0;
  list.innerHTML = items.map(item => {
    const chapter = book?.chapters.find(chapter => chapter.number === item.chapterNumber);
    const title = chapter?.title || item.chapterTitle || `Chapter ${item.chapterNumber}`;
    return `
      <li class="saved-item">
        <button class="saved-jump" type="button" data-jump-chapter="${item.chapterNumber}"
          data-jump-paragraph="${item.paragraphIndex}">
          <span class="saved-reference">Chapter ${item.chapterNumber} · ${escapeHTML(title)}</span>
          <span class="saved-text">${escapeHTML(item.text)}</span>
          ${item.note ? `<span class="saved-note">${escapeHTML(item.note)}</span>` : ""}
        </button>
        <button class="saved-remove" type="button" data-remove-passage="${escapeHTML(item.id)}"
          aria-label="Remove saved passage">Remove</button>
      </li>
    `;
  }).join("");
}

function renderBookmarkList() {
  const list = document.querySelector("#bookmark-list");
  const empty = document.querySelector("#bookmarks-empty");
  const slug = currentSlug();
  if (!list || !empty || !slug) return;
  const { book } = stateContext();
  const items = [...annotationsFor(slug).bookmarks].reverse();
  empty.hidden = items.length > 0;
  list.innerHTML = items.map(item => {
    const chapter = book?.chapters.find(chapter => chapter.number === item.chapterNumber);
    const title = item.chapterTitle || chapter?.title || `Chapter ${item.chapterNumber}`;
    return `
      <li class="bookmark-item">
        <button class="bookmark-jump" type="button" data-jump-chapter="${item.chapterNumber}"
          ${Number.isInteger(item.paragraphIndex) ? `data-jump-paragraph="${item.paragraphIndex}"` : ""}>
          <span>Chapter ${item.chapterNumber}</span>
          <span>${escapeHTML(title)}</span>
        </button>
        <button class="saved-remove" type="button" data-remove-bookmark="${escapeHTML(item.id)}"
          aria-label="Remove bookmark">Remove</button>
      </li>
    `;
  }).join("");
}

function renderCharacterList() {
  const list = document.querySelector("#character-list");
  const empty = document.querySelector("#characters-empty");
  const slug = currentSlug();
  if (!list || !empty || !slug) return;
  const items = annotationsFor(slug).characters;
  empty.hidden = items.length > 0;
  list.innerHTML = items.map(item => `
    <li class="character-item">
      <div class="character-item-head">
        <strong>${escapeHTML(item.name)}</strong>
        <button class="saved-remove" type="button" data-remove-character="${escapeHTML(item.id)}"
          aria-label="Remove ${escapeHTML(item.name)} note">Remove</button>
      </div>
      <label class="sr-only" for="character-note-${escapeHTML(item.id)}">Note for ${escapeHTML(item.name)}</label>
      <textarea class="character-item-note" id="character-note-${escapeHTML(item.id)}"
        rows="2" data-character-name="${escapeHTML(item.name)}">${escapeHTML(item.note)}</textarea>
    </li>
  `).join("");
}

function syncChapterNote() {
  const textarea = document.querySelector("#chapter-note");
  const label = document.querySelector("#chapter-note-label");
  const status = document.querySelector("#chapter-note-status");
  const { book, currentChapter } = stateContext();
  if (!textarea || !label) return;
  if (!book || !currentChapter) {
    textarea.value = "";
    textarea.disabled = true;
    label.textContent = "";
    if (status) status.textContent = "Open a chapter to write a note.";
    return;
  }
  textarea.disabled = false;
  label.textContent = `Chapter ${currentChapter.number}`;
  textarea.value = annotationsFor(book.slug).chapterNotes[currentChapter.number]?.text || "";
  if (status) status.textContent = textarea.value ? "Saved" : "";
}

function refreshNotebook({ note = false } = {}) {
  const { book } = stateContext();
  const title = document.querySelector("#notebook-book-title");
  if (title) title.textContent = book ? `${book.title} · private notebook` : "";
  if (note) syncChapterNote();
  renderSavedList();
  renderBookmarkList();
  renderCharacterList();
  updateNotebookBadge();
}

function syncSearchClear() {
  const input = document.querySelector("#novel-search");
  const clear = document.querySelector("#search-clear");
  if (input && clear) clear.hidden = !input.value;
}

function openSearch() {
  const dialog = document.querySelector("#search-dialog");
  const input = document.querySelector("#novel-search");
  syncSearchClear();
  const title = document.querySelector("#search-book-title");
  const { book } = stateContext();
  if (title) title.textContent = book ? `Across every chapter of ${book.title}` : "";
  openDialog(dialog, document.querySelector("#search-toggle"));
  window.setTimeout(() => input?.focus(), 60);
}

function openNotebook() {
  const dialog = document.querySelector("#notebook-dialog");
  refreshNotebook({ note: true });
  openDialog(dialog, document.querySelector("#notebook-toggle"));
  selectNotebookTab(activeNotebookTab);
}

function buildSearchIndex(book, chapters) {
  if (!book?.slug) return Promise.resolve([]);
  if (searchCache.has(book.slug)) return searchCache.get(book.slug);
  const promise = Promise.all(chapters.map(async chapter => {
    try {
      const source = await fetchChapterText(book, chapter);
      const parsed = parseMarkdown(source);
      return parsed.blocks
        .filter(block => block.type === "paragraph")
        .map(block => ({
          chapterNumber: chapter.number,
          chapterTitle: parsed.title || chapter.title || `Chapter ${chapter.number}`,
          paragraphIndex: block.paragraphIndex,
          text: block.text
        }));
    } catch {
      return [];
    }
  })).then(groups => groups.flat());
  searchCache.set(book.slug, promise);
  return promise;
}

function highlightSnippet(raw, terms) {
  const usable = [...new Set(terms.map(term => term.trim()).filter(term => term.length > 1))]
    .sort((a, b) => b.length - a.length);
  if (!usable.length) return escapeHTML(raw);
  const pattern = new RegExp(`(${usable.map(escapeRegex).join("|")})`, "ig");
  return raw.split(pattern).map((part, index) =>
    index % 2 ? `<mark>${escapeHTML(part)}</mark>` : escapeHTML(part)
  ).join("");
}

function snippetFor(text, query, terms) {
  const lower = text.toLowerCase();
  let at = lower.indexOf(query.toLowerCase());
  if (at < 0) {
    for (const term of terms) {
      at = lower.indexOf(term.toLowerCase());
      if (at >= 0) break;
    }
  }
  if (at < 0) at = 0;
  const start = Math.max(0, at - 55);
  const end = Math.min(text.length, start + 190);
  const raw = `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
  return highlightSnippet(raw, [query, ...terms]);
}

async function runSearch() {
  const input = document.querySelector("#novel-search");
  const status = document.querySelector("#search-status");
  const list = document.querySelector("#search-results");
  if (!input || !status || !list) return;
  const token = ++searchToken;
  const query = input.value.trim();
  if (query.length < 2) {
    status.textContent = "Type at least two characters.";
    list.innerHTML = "";
    return;
  }

  const { book, chapters } = stateContext();
  if (!book) return;
  status.textContent = "Searching every chapter…";
  list.innerHTML = "";

  const entries = await buildSearchIndex(book, chapters);
  if (token !== searchToken) return;

  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = [];
  for (const entry of entries) {
    const lower = entry.text.toLowerCase();
    const phrase = lower.includes(query.toLowerCase());
    const hits = terms.filter(term => lower.includes(term)).length;
    const allTerms = terms.every(term => lower.includes(term));
    if (!phrase && !allTerms) continue;
    let score = (phrase ? 12 : 0) + hits * 2;
    let from = 0;
    let count = 0;
    while ((from = lower.indexOf(query.toLowerCase(), from)) >= 0 && count < 12) {
      score += 1;
      count += 1;
      from += query.length;
    }
    matches.push({ ...entry, score });
  }

  matches.sort((a, b) => b.score - a.score || a.chapterNumber - b.chapterNumber ||
    a.paragraphIndex - b.paragraphIndex);

  if (!matches.length) {
    status.textContent = `No matches for “${query}” in the available chapters.`;
    return;
  }

  status.textContent =
    `${matches.length} match${matches.length === 1 ? "" : "es"} across the available chapters.`;
  list.innerHTML = matches.slice(0, 40).map(match => `
    <li>
      <button class="search-result" type="button" data-jump-chapter="${match.chapterNumber}"
        data-jump-paragraph="${match.paragraphIndex}">
        <span class="search-reference">
          <span>Chapter ${match.chapterNumber} · ${escapeHTML(match.chapterTitle)}</span>
          <span>Paragraph ${match.paragraphIndex + 1}</span>
        </span>
        <span class="search-snippet">${snippetFor(match.text, query, terms)}</span>
      </button>
    </li>
  `).join("");
}

function jumpTo({ chapter, paragraph }) {
  const chapterNumber = Number(chapter);
  const paragraphIndex = paragraph === undefined || paragraph === null || paragraph === ""
    ? null
    : Number(paragraph);
  const { book } = stateContext();
  if (!book || !Number.isInteger(chapterNumber)) return;
  if (Number.isInteger(paragraphIndex)) {
    const handled = readerAPI()?.jumpToCitation?.({
      novel: book.slug,
      chapterNumber,
      paragraphIndex
    });
    if (handled) return;
  }
  const target = book.chapters.find(item => item.number === chapterNumber);
  if (target) location.href = readerHref(book, target);
}

function applyHighlights() {
  const { book, currentChapter } = stateContext();
  const content = document.querySelector("#chapter-content");
  if (!book || !currentChapter || !content) return;
  const saved = annotationsFor(book.slug).saved.filter(
    item => item.chapterNumber === currentChapter.number
  );
  if (!saved.length) return;
  const byParagraph = new Map();
  for (const item of saved) {
    if (!byParagraph.has(item.paragraphIndex)) byParagraph.set(item.paragraphIndex, []);
    byParagraph.get(item.paragraphIndex).push(item);
  }

  for (const [paragraphIndex, marks] of byParagraph) {
    const paragraph = content.querySelector(`[data-paragraph="${paragraphIndex}"]`);
    if (!paragraph) continue;
    const text = paragraph.textContent;
    const ranges = marks
      .map(mark => ({
        ...mark,
        start: Math.max(0, Math.min(mark.start, text.length)),
        end: Math.max(0, Math.min(mark.end, text.length))
      }))
      .filter(mark => mark.end > mark.start)
      .sort((a, b) => a.start - b.start);

    let cursor = 0;
    const fragment = document.createDocumentFragment();
    for (const mark of ranges) {
      if (mark.start < cursor) continue;
      if (mark.start > cursor) fragment.append(text.slice(cursor, mark.start));
      const node = document.createElement("mark");
      node.className = "saved-passage";
      node.dataset.passageId = mark.id;
      node.title = "Saved passage";
      node.textContent = text.slice(mark.start, mark.end);
      fragment.append(node);
      cursor = mark.end;
    }
    if (cursor < text.length) fragment.append(text.slice(cursor));
    paragraph.replaceChildren(fragment);
  }
}

function hideSelectionToolbar() {
  const toolbar = document.querySelector("#selection-toolbar");
  if (toolbar) toolbar.hidden = true;
  pendingSelection = null;
}

function paragraphFor(node) {
  const element = node?.nodeType === 1 ? node : node?.parentElement;
  return element?.closest?.("[data-paragraph]") || null;
}

function updateSelectionToolbar() {
  const toolbar = document.querySelector("#selection-toolbar");
  const article = document.querySelector("#chapter-article");
  if (!toolbar || !article || article.hidden) {
    hideSelectionToolbar();
    return;
  }
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) {
    hideSelectionToolbar();
    return;
  }
  const range = selection.getRangeAt(0);
  if (!article.contains(range.commonAncestorContainer)) {
    hideSelectionToolbar();
    return;
  }
  const startParagraph = paragraphFor(range.startContainer);
  const endParagraph = paragraphFor(range.endContainer);
  if (!startParagraph || startParagraph !== endParagraph) {
    hideSelectionToolbar();
    return;
  }
  const selectedText = range.toString();
  if (selectedText.trim().length < 3) {
    hideSelectionToolbar();
    return;
  }

  const paragraphIndex = Number(startParagraph.dataset.paragraph);
  if (!Number.isInteger(paragraphIndex)) {
    hideSelectionToolbar();
    return;
  }
  const before = document.createRange();
  before.selectNodeContents(startParagraph);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  const end = start + selectedText.length;
  const rect = range.getBoundingClientRect();
  if (!rect || (!rect.width && !rect.height)) {
    hideSelectionToolbar();
    return;
  }

  pendingSelection = {
    paragraphIndex,
    start,
    end,
    text: selectedText
  };

  const placeBelow = rect.top < 74;
  toolbar.hidden = false;
  toolbar.classList.toggle("is-below", placeBelow);
  toolbar.style.left = `${Math.min(window.innerWidth - 12, Math.max(12, rect.left + rect.width / 2))}px`;
  toolbar.style.top = `${placeBelow ? rect.bottom + 8 : rect.top - 8}px`;
}

function saveSelection() {
  const { book, currentChapter } = stateContext();
  if (!book || !currentChapter || !pendingSelection) return;
  const saved = addSavedPassage(book.slug, {
    chapterNumber: currentChapter.number,
    paragraphIndex: pendingSelection.paragraphIndex,
    start: pendingSelection.start,
    end: pendingSelection.end,
    text: pendingSelection.text
  });
  if (!saved) {
    readerAPI()?.notify?.("That selection could not be saved.");
    return;
  }
  window.getSelection()?.removeAllRanges();
  hideSelectionToolbar();
  applyHighlights();
  updateNotebookBadge();
  readerAPI()?.notify?.("Passage saved to your notebook.");
}

function addCurrentBookmark() {
  const { book } = stateContext();
  const position = readerAPI()?.getReadingPosition?.();
  if (!book || !position) return;
  const existing = annotationsFor(book.slug).bookmarks.some(item =>
    item.chapterNumber === position.chapterNumber &&
    item.paragraphIndex === position.paragraphIndex
  );
  addBookmark(book.slug, position);
  refreshNotebook();
  readerAPI()?.notify?.(
    existing ? "This spot is already bookmarked." : "Bookmark saved."
  );
}

function updateFullscreenControls() {
  const active = Boolean(document.fullscreenElement);
  const button = document.querySelector("#fullscreen-toggle");
  const settings = document.querySelector("#fullscreen-settings");
  if (button) {
    button.setAttribute("aria-pressed", String(active));
    button.setAttribute("aria-label", active ? "Exit fullscreen" : "Enter fullscreen");
    button.title = active ? "Exit fullscreen" : "Fullscreen";
  }
  if (settings) settings.textContent = active ? "Exit fullscreen" : "Enter fullscreen";
}

async function toggleFullscreen() {
  if (!document.fullscreenEnabled || typeof document.documentElement.requestFullscreen !== "function") {
    readerAPI()?.notify?.("Fullscreen is not available in this browser.");
    return;
  }
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    readerAPI()?.notify?.("Fullscreen could not be opened.");
  }
  updateFullscreenControls();
}

function bindTools() {
  document.querySelector("#search-toggle")?.addEventListener("click", openSearch);
  document.querySelector("#notebook-toggle")?.addEventListener("click", openNotebook);
  document.querySelector("#fullscreen-toggle")?.addEventListener("click", toggleFullscreen);
  document.querySelector("#fullscreen-settings")?.addEventListener("click", toggleFullscreen);
  document.querySelector("#bookmark-current")?.addEventListener("click", addCurrentBookmark);
  document.querySelector("#save-selection")?.addEventListener("click", saveSelection);
  document.querySelector("#dismiss-selection")?.addEventListener("click", () => {
    hideSelectionToolbar();
    window.getSelection()?.removeAllRanges();
  });
  document.querySelector("#selection-toolbar")?.addEventListener("pointerdown", event => {
    event.preventDefault();
  });

  for (const button of document.querySelectorAll("[data-tool-close]")) {
    button.addEventListener("click", () => closeDialog(button.closest("dialog")));
  }

  for (const dialog of document.querySelectorAll(".tool-dialog")) {
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      closeDialog(dialog);
    });
    dialog.addEventListener("click", event => {
      if (event.target === dialog) closeDialog(dialog);
    });
  }

  for (const tab of document.querySelectorAll("[data-notebook-tab]")) {
    tab.addEventListener("click", () => selectNotebookTab(tab.dataset.notebookTab));
  }

  document.querySelector("#chapter-note")?.addEventListener("input", event => {
    const { book, currentChapter } = stateContext();
    const status = document.querySelector("#chapter-note-status");
    if (!book || !currentChapter) return;
    saveChapterNote(book.slug, currentChapter.number, event.target.value);
    if (status) status.textContent = event.target.value.trim() ? "Saved" : "";
    updateNotebookBadge();
  });

  const searchInput = document.querySelector("#novel-search");
  const searchClear = document.querySelector("#search-clear");
  searchInput?.addEventListener("input", () => {
    syncSearchClear();
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(runSearch, 170);
  });
  searchClear?.addEventListener("click", () => {
    if (!searchInput) return;
    searchInput.value = "";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    searchInput.focus();
  });

  document.querySelector("#search-results")?.addEventListener("click", event => {
    const button = event.target.closest("[data-jump-chapter]");
    if (!button) return;
    closeDialog(document.querySelector("#search-dialog"));
    jumpTo({
      chapter: button.dataset.jumpChapter,
      paragraph: button.dataset.jumpParagraph
    });
  });

  document.querySelector("#saved-list")?.addEventListener("click", event => {
    const remove = event.target.closest("[data-remove-passage]");
    if (remove) {
      const slug = currentSlug();
      if (!slug) return;
      removeSavedPassage(slug, remove.dataset.removePassage);
      renderSavedList();
      updateNotebookBadge();
      applyHighlights();
      return;
    }
    const jump = event.target.closest("[data-jump-chapter]");
    if (!jump) return;
    closeDialog(document.querySelector("#notebook-dialog"));
    jumpTo({
      chapter: jump.dataset.jumpChapter,
      paragraph: jump.dataset.jumpParagraph
    });
  });

  document.querySelector("#bookmark-list")?.addEventListener("click", event => {
    const remove = event.target.closest("[data-remove-bookmark]");
    if (remove) {
      const slug = currentSlug();
      if (!slug) return;
      removeBookmark(slug, remove.dataset.removeBookmark);
      renderBookmarkList();
      updateNotebookBadge();
      return;
    }
    const jump = event.target.closest("[data-jump-chapter]");
    if (!jump) return;
    closeDialog(document.querySelector("#notebook-dialog"));
    jumpTo({
      chapter: jump.dataset.jumpChapter,
      paragraph: jump.dataset.jumpParagraph
    });
  });

  document.querySelector("#character-form")?.addEventListener("submit", event => {
    event.preventDefault();
    const slug = currentSlug();
    const name = document.querySelector("#character-name");
    const note = document.querySelector("#character-note");
    if (!slug || !name?.value.trim()) return;
    addCharacterNote(slug, name.value, note?.value || "");
    name.value = "";
    if (note) note.value = "";
    renderCharacterList();
    updateNotebookBadge();
    name.focus();
  });

  document.querySelector("#character-list")?.addEventListener("click", event => {
    const remove = event.target.closest("[data-remove-character]");
    const slug = currentSlug();
    if (!remove || !slug) return;
    removeCharacterNote(slug, remove.dataset.removeCharacter);
    renderCharacterList();
    updateNotebookBadge();
  });

  document.querySelector("#character-list")?.addEventListener("change", event => {
    const textarea = event.target.closest("[data-character-name]");
    const slug = currentSlug();
    if (!textarea || !slug) return;
    addCharacterNote(slug, textarea.dataset.characterName, textarea.value);
    updateNotebookBadge();
  });

  const scheduleSelection = () => {
    window.clearTimeout(selectionTimer);
    selectionTimer = window.setTimeout(updateSelectionToolbar, 80);
  };
  document.addEventListener("selectionchange", scheduleSelection);
  document.addEventListener("pointerup", scheduleSelection);
  document.addEventListener("keyup", event => {
    if (event.shiftKey || event.key.startsWith("Arrow")) scheduleSelection();
  });
  window.addEventListener("scroll", hideSelectionToolbar, { passive: true });
  document.addEventListener("fullscreenchange", updateFullscreenControls);

  window.addEventListener("bookroom:chapterchange", () => {
    hideSelectionToolbar();
    applyHighlights();
    refreshNotebook({ note: true });
  });
}

export function initReaderTools() {
  if (initialised) return;
  initialised = true;
  injectToolsMarkup();
  bindTools();
  updateFullscreenControls();
  selectNotebookTab(activeNotebookTab);
  if (stateContext().book) {
    applyHighlights();
    updateNotebookBadge();
  }
}
