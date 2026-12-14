import { parseMarkdown } from "../shared/markdown.js";
import {
  loadLibraryIndex,
  loadBookBySlug,
  fetchChapterText,
  readerHref,
  bookHref,
  ContentError
} from "./data.js";
import {
  readProgress,
  saveReadingLocation,
  getChapterPosition,
  percentForPosition,
  chapterReadingState
} from "./progress.js";
import { escapeHTML, formatPercent } from "./render.js";
import { setReaderContext } from "./context.js";
import { addReadingTime, beginReadingSession, recordHistory } from "./platform-state.js";
import { initReaderTools } from "./reader-tools.js";

const SETTINGS_KEY = "bookroom.reader.settings.v1";
const LINE_HEIGHTS = new Set([1.5, 1.75, 2, 2.25]);
const DEFAULT_SETTINGS = { fontSize: 19, lineHeight: 1.75 };

const elements = {
  article: document.querySelector("#chapter-article"),
  content: document.querySelector("#chapter-content"),
  title: document.querySelector("#chapter-title"),
  kicker: document.querySelector("#chapter-kicker"),
  progressLabel: document.querySelector("#chapter-progress-label"),
  loading: document.querySelector("#chapter-loading"),
  error: document.querySelector("#chapter-error"),
  errorTitle: document.querySelector("#chapter-error-title"),
  errorMessage: document.querySelector("#chapter-error-message"),
  errorRetry: document.querySelector("#chapter-error-retry"),
  errorBack: document.querySelector("#chapter-error-back"),
  pager: document.querySelector("#chapter-pager"),
  previous: document.querySelector("#previous-chapter"),
  previousTitle: document.querySelector("#previous-title"),
  next: document.querySelector("#next-chapter"),
  nextTitle: document.querySelector("#next-title"),
  bookLink: document.querySelector("#reader-book-link"),
  chaptersToggle: document.querySelector("#chapters-toggle"),
  chaptersDialog: document.querySelector("#chapters-dialog"),
  chapterList: document.querySelector("#chapter-list-dialog"),
  chaptersBookTitle: document.querySelector("#chapters-book-title"),
  settingsToggle: document.querySelector("#settings-toggle"),
  settingsDialog: document.querySelector("#settings-dialog"),
  fontSize: document.querySelector("#font-size"),
  fontSizeValue: document.querySelector("#font-size-value"),
  lineButtons: [...document.querySelectorAll("[data-line-height]")],
  resetSettings: document.querySelector("#reset-settings"),
  progress: document.querySelector("#reading-progress"),
  progressBar: document.querySelector("#reading-progress-bar"),
  toast: document.querySelector("#reader-toast")
};

const state = {
  book: null,
  chapters: [],
  currentIndex: -1,
  currentChapter: null,
  cache: new Map(),
  progress: null,
  settings: readSettings(),
  loadToken: 0,
  suppressScroll: false,
  saveTimer: null,
  lastPosition: null,
  failed: null,
  sessionRecorded: false
};

function readSettings() {
  try {
    const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
    if (!stored) return { ...DEFAULT_SETTINGS };
    const fontSize = Number(stored.fontSize);
    const lineHeight = Number(stored.lineHeight);
    return {
      fontSize: Number.isFinite(fontSize) && fontSize >= 16 && fontSize <= 26
        ? fontSize
        : DEFAULT_SETTINGS.fontSize,
      lineHeight: LINE_HEIGHTS.has(lineHeight) ? lineHeight : DEFAULT_SETTINGS.lineHeight
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  } catch {
    // Settings still apply for this visit.
  }
}

function applySettings() {
  document.documentElement.style.setProperty("--reader-size", `${state.settings.fontSize}px`);
  document.documentElement.style.setProperty("--reader-line", String(state.settings.lineHeight));
  if (elements.fontSize) elements.fontSize.value = String(state.settings.fontSize);
  if (elements.fontSizeValue) elements.fontSizeValue.textContent = `${state.settings.fontSize}px`;
  for (const button of elements.lineButtons) {
    const selected = Number(button.dataset.lineHeight) === state.settings.lineHeight;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  }
}

function setSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  applySettings();
  saveSettings();
}

function showToast(message) {
  if (!elements.toast) return;
  elements.toast.textContent = message;
  elements.toast.classList.add("is-visible");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    elements.toast.classList.remove("is-visible");
  }, 2600);
}

function showLoading() {
  if (elements.loading) elements.loading.hidden = false;
  if (elements.error) elements.error.hidden = true;
  if (elements.article) elements.article.hidden = true;
  if (elements.pager) elements.pager.hidden = true;
}

function setPagerLink(element, titleNode, chapter, fallback) {
  if (!element) return;
  if (chapter) {
    element.href = readerHref(state.book, chapter);
    element.classList.remove("is-disabled");
    element.removeAttribute("aria-disabled");
    element.removeAttribute("tabindex");
    if (titleNode) titleNode.textContent = chapter.title || `Chapter ${chapter.number}`;
  } else {
    element.removeAttribute("href");
    element.classList.add("is-disabled");
    element.setAttribute("aria-disabled", "true");
    element.setAttribute("tabindex", "-1");
    if (titleNode) titleNode.textContent = fallback;
  }
}

function updatePager() {
  const previous = state.chapters[state.currentIndex - 1] || null;
  const next = state.chapters[state.currentIndex + 1] || null;
  setPagerLink(elements.previous, elements.previousTitle, previous, "Start of book");
  setPagerLink(elements.next, elements.nextTitle, next, "End of available chapters");
}

function chapterListMarkup() {
  return state.chapters.map((chapter, index) => {
    const readingState = chapterReadingState(state.book, state.progress, chapter);
    const label = readingState === "read" ? "Read" : readingState === "reading" ? "Reading" : "";
    const current = index === state.currentIndex;
    return `
      <li>
        <a class="chapter-list-link${current ? " is-current" : ""}"
          href="${escapeHTML(readerHref(state.book, chapter))}"
          data-chapter-index="${index}"${current ? ' aria-current="page"' : ""}>
          <span class="chapter-list-number">${String(index + 1).padStart(2, "0")}</span>
          <span class="chapter-list-copy">
            <span class="chapter-list-label">Chapter ${chapter.number}</span>
            <span class="chapter-list-title">${escapeHTML(chapter.title || `Chapter ${chapter.number}`)}</span>
          </span>
          <span class="chapter-list-state ${readingState}">${label}</span>
        </a>
      </li>
    `;
  }).join("");
}

function renderChapterList() {
  if (elements.chapterList) elements.chapterList.innerHTML = chapterListMarkup();
  if (elements.chaptersBookTitle) {
    elements.chaptersBookTitle.textContent = state.book?.title || "Chapters";
  }
}

function renderChapter(parsed) {
  const fragment = document.createDocumentFragment();
  let stagger = 0;

  for (const block of parsed.blocks) {
    if (block.type === "paragraph") {
      const paragraph = document.createElement("p");
      paragraph.dataset.paragraph = String(block.paragraphIndex);
      paragraph.style.setProperty("--line-i", String(Math.min(stagger++, 8)));
      paragraph.textContent = block.text;
      fragment.append(paragraph);
      continue;
    }

    if (block.type === "scene-break") {
      const breakNode = document.createElement("div");
      breakNode.className = "scene-break";
      breakNode.style.setProperty("--line-i", String(Math.min(stagger++, 8)));
      breakNode.setAttribute("aria-hidden", "true");
      breakNode.textContent = block.marker;
      fragment.append(breakNode);
      continue;
    }

    if (block.type === "heading") {
      const heading = document.createElement(`h${Math.min(4, Math.max(2, block.level))}`);
      heading.style.setProperty("--line-i", String(Math.min(stagger++, 8)));
      heading.textContent = block.text;
      fragment.append(heading);
    }
  }

  elements.content.replaceChildren(fragment);
}

function currentFraction() {
  const max = document.documentElement.scrollHeight - window.innerHeight;
  if (max <= 0) return 0;
  return Math.min(1, Math.max(0, window.scrollY / max));
}

function visibleAnchor() {
  if (!elements.content || elements.article?.hidden) return null;
  const paragraphs = elements.content.querySelectorAll("[data-paragraph]");
  if (!paragraphs.length) return null;
  const header = document.querySelector(".reader-header");
  const threshold = (header?.getBoundingClientRect().height || 64) + 80;
  let anchor = paragraphs[0];
  for (const paragraph of paragraphs) {
    if (paragraph.getBoundingClientRect().top <= threshold) anchor = paragraph;
    else break;
  }
  return Number(anchor.dataset.paragraph);
}

function updateProgressUI() {
  if (!state.currentChapter || !state.book) return;
  const fraction = currentFraction();
  const percent = percentForPosition(state.book, state.currentChapter.number, fraction);
  if (elements.progressBar) elements.progressBar.style.width = `${percent}%`;
  if (elements.progress) {
    elements.progress.setAttribute("aria-valuenow", String(Math.round(percent)));
    elements.progress.setAttribute("aria-valuetext", `${formatPercent(percent)} of the book read`);
  }
  if (elements.progressLabel) {
    elements.progressLabel.textContent = `${formatPercent(percent)} of book`;
  }
}

function persistPosition(fraction, anchor) {
  if (!state.currentChapter) return;
  state.lastPosition = { fraction, anchor };
  state.progress = saveReadingLocation(state.book.slug, state.book, {
    chapterNumber: state.currentChapter.number,
    fraction,
    anchorParagraph: anchor
  });
}

function scheduleProgressSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    if (state.currentChapter && !state.suppressScroll) {
      persistPosition(currentFraction(), visibleAnchor());
    }
  }, 450);
}

let scrollFrame = null;

function onScroll() {
  if (state.suppressScroll || scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = null;
    if (!state.currentChapter) return;
    const anchor = visibleAnchor();
    updateProgressUI();
    setReaderContext({ paragraphIndex: anchor });
    scheduleProgressSave();
  });
}

function clearCitationHighlight() {
  elements.content?.querySelectorAll(".is-cited").forEach(node => {
    node.classList.remove("is-cited");
    node.removeAttribute("tabindex");
  });
}

function highlightParagraph(paragraphIndex, { scroll = true, announce = true } = {}) {
  if (!Number.isInteger(paragraphIndex)) return false;
  clearCitationHighlight();
  const paragraph = elements.content?.querySelector(
    `[data-paragraph="${paragraphIndex}"]`
  );
  if (!paragraph) return false;

  paragraph.classList.add("is-cited");
  paragraph.setAttribute("tabindex", "-1");
  if (scroll) {
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    requestAnimationFrame(() => {
      paragraph.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
      paragraph.focus({ preventScroll: true });
    });
  }
  if (announce) showToast("Passage highlighted");
  return true;
}

function restoreScroll({ restore, paragraph }) {
  if (Number.isInteger(paragraph)) {
    if (!highlightParagraph(paragraph)) showToast("That passage could not be located in this chapter.");
    return;
  }

  if (restore) {
    const position = getChapterPosition(state.progress, state.currentChapter.number);
    if (Number.isInteger(position.anchorParagraph)) {
      const target = elements.content.querySelector(
        `[data-paragraph="${position.anchorParagraph}"]`
      );
      if (target) {
        const header = document.querySelector(".reader-header");
        const offset = (header?.getBoundingClientRect().height || 64) + 36;
        const top = window.scrollY + target.getBoundingClientRect().top - offset;
        window.scrollTo(0, Math.max(0, top));
        return;
      }
    }
    if (position.fraction > 0) {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      window.scrollTo(0, Math.max(0, max * position.fraction));
      return;
    }
  }

  window.scrollTo(0, 0);
}

function updateChapterURL({ historyMode, paragraph }) {
  const url = new URL(location.href);
  url.searchParams.set("novel", state.book.slug);
  url.searchParams.set("chapter", String(state.currentChapter.number));
  url.searchParams.delete("resume");
  if (Number.isInteger(paragraph)) {
    url.searchParams.set("p", String(paragraph));
    url.searchParams.set("highlight", "1");
  } else {
    url.searchParams.delete("p");
    url.searchParams.delete("highlight");
  }
  if (historyMode === "push") history.pushState({}, "", url);
  else if (historyMode === "replace") history.replaceState({}, "", url);
}

function prefetchAround(index) {
  for (const offset of [-1, 1]) {
    const chapter = state.chapters[index + offset];
    if (!chapter || state.cache.has(chapter.file)) continue;
    fetchChapterText(state.book, chapter)
      .then(text => state.cache.set(chapter.file, text))
      .catch(() => {});
  }
}

async function openChapter(index, options = {}) {
  const {
    historyMode = "push",
    restore = false,
    paragraph = null
  } = options;

  const chapter = state.chapters[index];
  if (!chapter) return;
  const token = ++state.loadToken;
  state.failed = { index, options };
  state.suppressScroll = true;
  showLoading();

  try {
    let source = state.cache.get(chapter.file);
    if (source === undefined) {
      source = await fetchChapterText(state.book, chapter);
      state.cache.set(chapter.file, source);
    }
    if (token !== state.loadToken) return;

    const parsed = parseMarkdown(source);
    const title = parsed.title || chapter.title || `Chapter ${chapter.number}`;

    state.currentIndex = index;
    state.currentChapter = chapter;
    state.progress = readProgress(state.book.slug, state.book);

    elements.title.textContent = title;
    elements.kicker.textContent = `Chapter ${chapter.number} of ${state.chapters.length}`;
    renderChapter(parsed);
    elements.article.hidden = false;
    elements.article.classList.remove("is-entering");
    void elements.article.offsetWidth;
    elements.article.classList.add("is-entering");
    elements.loading.hidden = true;
    elements.error.hidden = true;
    elements.pager.hidden = false;

    updatePager();
    renderChapterList();
    updateChapterURL({ historyMode, paragraph });
    document.title = `${title} — ${state.book.title}`;
    setReaderContext({
      novel: state.book.slug,
      novelTitle: state.book.title,
      chapterNumber: chapter.number,
      chapterTitle: title,
      paragraphIndex: null
    });

    state.suppressScroll = false;
    restoreScroll({ restore, paragraph });
    const anchor = visibleAnchor();
    updateProgressUI();
    setReaderContext({ paragraphIndex: anchor });
    persistPosition(currentFraction(), anchor);
    recordHistory({
      slug: state.book.slug,
      chapterNumber: chapter.number,
      chapterTitle: title
    });
    if (!state.sessionRecorded) {
      state.sessionRecorded = true;
      beginReadingSession(state.book.slug);
    }
    window.dispatchEvent(new CustomEvent("bookroom:chapterchange", {
      detail: {
        book: state.book,
        chapters: state.chapters,
        chapter,
        title,
        chapterIndex: index
      }
    }));
    prefetchAround(index);
  } catch (error) {
    if (token !== state.loadToken) return;
    state.suppressScroll = false;
    showChapterError(error, { index, options });
  }
}

function showChapterError(error, failed) {
  elements.loading.hidden = true;
  elements.article.hidden = true;
  elements.pager.hidden = true;
  elements.error.hidden = false;
  const missing = error instanceof ContentError &&
    (error.status === 404 || error.kind === "missing");
  elements.errorTitle.textContent = missing
    ? "This chapter could not be found."
    : "This chapter could not be loaded.";
  elements.errorMessage.textContent = error?.message ||
    "Check your connection and try again.";
  if (elements.errorBack) {
    elements.errorBack.href = state.book ? bookHref(state.book.slug) : "./";
    elements.errorBack.textContent = state.book ? "Back to book" : "Back to library";
  }

  elements.errorRetry.onclick = () => {
    if (failed) openChapter(failed.index, { ...failed.options, historyMode: "replace" });
    else loadBook();
  };

  if (state.book) {
    setReaderContext({
      novel: state.book.slug,
      novelTitle: state.book.title,
      chapterNumber: null,
      chapterTitle: null,
      paragraphIndex: null
    });
  }
}

async function routeFromLocation({ initial = false } = {}) {
  const params = new URLSearchParams(location.search);
  const chapterNumber = Number(params.get("chapter"));
  const paragraphRaw = params.get("p");
  const paragraph = paragraphRaw !== null && Number.isInteger(Number(paragraphRaw))
    ? Number(paragraphRaw)
    : null;
  const resume = params.has("resume") || paragraph !== null || !params.has("chapter");

  let index = -1;
  if (params.has("chapter")) {
    index = state.chapters.findIndex(chapter => chapter.number === chapterNumber);
    if (index < 0) {
      showChapterError(
        new ContentError("That chapter is not listed in this book.", { kind: "missing" }),
        { index: 0, options: {} }
      );
      return;
    }
  } else {
    const savedIndex = state.chapters.findIndex(
      chapter => chapter.number === state.progress.currentChapter
    );
    index = savedIndex >= 0 ? savedIndex : 0;
  }

  if (paragraph !== null) index = Math.max(0, index);
  await openChapter(index, {
    historyMode: initial || !params.has("chapter") ? "replace" : "none",
    restore: resume,
    paragraph
  });
}

async function loadBook() {
  showLoading();
  try {
    const params = new URLSearchParams(location.search);
    let slug = params.get("novel");
    if (!slug) {
      const index = await loadLibraryIndex();
      slug = index.novels[0]?.slug || "";
    }
    if (!slug) throw new ContentError("The library does not contain any novels yet.");

    const book = await loadBookBySlug(slug);
    state.book = book;
    state.chapters = book.chapters;
    state.progress = readProgress(book.slug, book);

    if (elements.bookLink) {
      elements.bookLink.textContent = book.title;
      elements.bookLink.href = bookHref(book.slug);
    }
    setReaderContext({
      novel: book.slug,
      novelTitle: book.title,
      chapterNumber: null,
      chapterTitle: null,
      paragraphIndex: null
    });
    renderChapterList();
    await routeFromLocation({ initial: true });
  } catch (error) {
    showChapterError(error, null);
  }
}

function openDialog(dialog, opener) {
  if (!dialog || dialog.open) return;
  dialog._opener = opener || document.activeElement;
  dialog.classList.remove("is-closing");
  dialog.showModal();
}

function closeDialog(dialog) {
  if (!dialog?.open || dialog.classList.contains("is-closing")) return;
  dialog.classList.add("is-closing");
  setTimeout(() => {
    if (dialog.open) dialog.close();
    dialog.classList.remove("is-closing");
    if (dialog._opener?.focus) dialog._opener.focus();
  }, 150);
}

function updateSettingsControls() {
  applySettings();
}

function bindUI() {
  elements.chaptersToggle?.addEventListener("click", () => {
    renderChapterList();
    openDialog(elements.chaptersDialog, elements.chaptersToggle);
  });

  elements.settingsToggle?.addEventListener("click", () => {
    updateSettingsControls();
    openDialog(elements.settingsDialog, elements.settingsToggle);
  });

  document.querySelectorAll("[data-close-dialog]").forEach(button => {
    button.addEventListener("click", () => closeDialog(button.closest("dialog")));
  });

  document.querySelectorAll("dialog").forEach(dialog => {
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      closeDialog(dialog);
    });
    dialog.addEventListener("click", event => {
      if (event.target === dialog) closeDialog(dialog);
    });
  });

  elements.chapterList?.addEventListener("click", event => {
    const link = event.target.closest("a[data-chapter-index]");
    if (!link) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    closeDialog(elements.chaptersDialog);
    openChapter(Number(link.dataset.chapterIndex), { historyMode: "push" });
  });

  elements.previous?.addEventListener("click", event => {
    if (elements.previous.classList.contains("is-disabled")) {
      event.preventDefault();
      return;
    }
    if (state.currentIndex > 0) {
      event.preventDefault();
      openChapter(state.currentIndex - 1, { historyMode: "push" });
    }
  });

  elements.next?.addEventListener("click", event => {
    if (elements.next.classList.contains("is-disabled")) {
      event.preventDefault();
      return;
    }
    if (state.currentIndex < state.chapters.length - 1) {
      event.preventDefault();
      openChapter(state.currentIndex + 1, { historyMode: "push" });
    }
  });

  elements.fontSize?.addEventListener("input", () => {
    setSettings({ fontSize: Number(elements.fontSize.value) });
  });

  for (const button of elements.lineButtons) {
    button.addEventListener("click", () => {
      setSettings({ lineHeight: Number(button.dataset.lineHeight) });
    });
  }

  elements.resetSettings?.addEventListener("click", () => {
    setSettings({ ...DEFAULT_SETTINGS });
  });

  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll);
  window.setInterval(() => {
    if (document.visibilityState === "visible" && state.currentChapter && state.book) {
      addReadingTime(state.book.slug, 15);
    }
  }, 15000);
  window.addEventListener("pagehide", () => {
    if (state.currentChapter) {
      persistPosition(currentFraction(), visibleAnchor());
    }
  });
  window.addEventListener("popstate", () => {
    routeFromLocation({ initial: false });
  });

  window.BookroomReader = {
    getState() {
      return {
        book: state.book,
        chapters: state.chapters,
        currentChapter: state.currentChapter,
        currentIndex: state.currentIndex
      };
    },
    getReadingPosition() {
      if (!state.currentChapter) return null;
      return {
        chapterNumber: state.currentChapter.number,
        chapterTitle:
          elements.title?.textContent ||
          state.currentChapter.title ||
          `Chapter ${state.currentChapter.number}`,
        paragraphIndex: visibleAnchor(),
        fraction: currentFraction()
      };
    },
    notify(message) {
      showToast(message);
    },
    jumpToCitation(citation) {
      if (!state.book || !citation || citation.novel !== state.book.slug) return false;
      if (!Number.isInteger(citation.chapterNumber) || !Number.isInteger(citation.paragraphIndex)) {
        return false;
      }
      const index = state.chapters.findIndex(
        chapter => chapter.number === citation.chapterNumber
      );
      if (index < 0) return false;

      if (index === state.currentIndex) {
        highlightParagraph(citation.paragraphIndex);
        setReaderContext({ paragraphIndex: citation.paragraphIndex });
        return true;
      }

      openChapter(index, {
        historyMode: "push",
        paragraph: citation.paragraphIndex
      });
      return true;
    }
  };
}

applySettings();
bindUI();
initReaderTools();
loadBook();
