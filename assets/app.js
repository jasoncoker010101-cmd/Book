const chapters = [
  { title: "What's Beyond the Sky?", file: "novels/gilded-fall/chapters/whats-beyond-the-sky.md" },
  { title: "falling", file: "novels/gilded-fall/chapters/falling.md" }
];

const $ = selector => document.querySelector(selector);
const progressKey = "bookroom-gilded-fall-progress";
let current = 0;
let chapterTexts = [];

function getProgress() {
  try { return JSON.parse(localStorage.getItem(progressKey) || "{}"); }
  catch { return {}; }
}

function saveProgress() {
  const progress = getProgress();
  progress.last = current;
  localStorage.setItem(progressKey, JSON.stringify(progress));
}

function escapeHTML(value) {
  return value.replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function renderLandingList() {
  const list = $("#landing-chapter-list");
  if (!list) return;
  list.innerHTML = chapters.map((chapter, index) =>
    '<a class="landing-chapter-link" href="reader.html?chapter=' + (index + 1) +
    '">Chapter ' + (index + 1) + '</a>'
  ).join("");
}

function parseMarkdown(markdown) {
  return markdown
    .replace(/^#\s+(.+)$/m, "")
    .split(/\n\s*\n/)
    .map(part => part.trim())
    .filter(Boolean)
    .map((paragraph, index) => {
      if (/^\*{3,}$/.test(paragraph)) {
        return '<p class="scene-break">* * *</p>';
      }
      return '<p data-paragraph="' + index + '">' +
        escapeHTML(paragraph).replace(/\n/g, "<br>") + '</p>';
    }).join("");
}

async function loadChapters() {
  chapterTexts = await Promise.all(chapters.map(async chapter => {
    const response = await fetch(chapter.file);
    if (!response.ok) throw new Error("Could not load " + chapter.file);
    return response.text();
  }));
}

function openChapter(index, scroll = true) {
  if (index < 0 || index >= chapters.length) return;
  current = index;
  $("#chapter-content").innerHTML =
    '<h1>' + escapeHTML(chapters[index].title) + '</h1>' +
    parseMarkdown(chapterTexts[index]);
  $("#chapter-number").textContent = "CHAPTER " + (index + 1);
  $("#previous-chapter").disabled = index === 0;
  $("#next-chapter").disabled = index === chapters.length - 1;
  saveProgress();

  const url = new URL(location.href);
  url.searchParams.set("chapter", index + 1);
  history.replaceState({}, "", url);
  if (scroll) window.scrollTo({ top: 0, behavior: "smooth" });
}

async function initReader() {
  if (!$("#chapter-content")) return;
  try {
    await loadChapters();
    const requested = Number(new URLSearchParams(location.search).get("chapter")) - 1;
    const saved = getProgress().last;
    const start = Number.isInteger(requested) && requested >= 0 && requested < chapters.length
      ? requested
      : (Number.isInteger(saved) && saved >= 0 && saved < chapters.length ? saved : 0);
    openChapter(start, false);
  } catch {
    $("#chapter-content").innerHTML =
      '<p class="loading">The chapter could not be loaded. Please refresh and try again.</p>';
  }
}

function setupSettings() {
  const toggle = $("#settings-toggle");
  if (!toggle) return;
  const popover = $("#settings-popover");
  const size = $("#font-size");
  const value = $("#font-size-value");
  const line = $("#line-height");

  toggle.addEventListener("click", () => {
    popover.hidden = !popover.hidden;
    $("#assistant-panel").hidden = true;
  });
  size.addEventListener("input", () => {
    document.documentElement.style.setProperty("--reader-size", size.value + "px");
    value.textContent = size.value + "px";
  });
  line.addEventListener("change", () => {
    document.documentElement.style.setProperty("--reader-line", line.value);
  });
}

function searchBook(query) {
  const output = $("#search-results");
  const term = query.trim().toLowerCase();
  if (!term) { output.innerHTML = ""; return; }

  const matches = [];
  chapterTexts.forEach((chapter, chapterIndex) => {
    const paragraphs = chapter.replace(/^#.*$/m, "")
      .split(/\n\s*\n/)
      .filter(part => part.trim() && !/^\*{3,}$/.test(part));
    paragraphs.forEach((paragraph, paragraphIndex) => {
      if (paragraph.toLowerCase().includes(term)) {
        matches.push({ chapterIndex, paragraphIndex, paragraph });
      }
    });
  });

  output.innerHTML = matches.length
    ? matches.slice(0, 12).map(match =>
      '<div class="search-result" data-chapter="' + match.chapterIndex +
      '" data-paragraph="' + match.paragraphIndex + '">' +
      '<strong>Chapter ' + (match.chapterIndex + 1) + '</strong>' +
      '<small>MATCH</small><p>' +
      escapeHTML(match.paragraph.slice(0, 210)) +
      (match.paragraph.length > 210 ? "…" : "") + '</p></div>'
    ).join("")
    : '<p class="no-results">No exact text matches. Try another word or phrase.</p>';

  output.querySelectorAll(".search-result").forEach(result => {
    result.addEventListener("click", () => {
      const chapterIndex = Number(result.dataset.chapter);
      const paragraphIndex = Number(result.dataset.paragraph);
      openChapter(chapterIndex);
      setTimeout(() => {
        const paragraph = document.querySelector('[data-paragraph="' + paragraphIndex + '"]');
        if (paragraph) {
          paragraph.classList.add("highlight");
          paragraph.scrollIntoView({ behavior: "smooth", block: "center" });
        }
        $("#assistant-panel").hidden = true;
      }, 120);
    });
  });
}

function setupAssistant() {
  const toggle = $("#assistant-toggle");
  if (!toggle) return;
  const panel = $("#assistant-panel");

  toggle.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    $("#settings-popover").hidden = true;
    if (!panel.hidden) $("#book-search").focus();
  });
  $("#search-form").addEventListener("submit", event => {
    event.preventDefault();
    searchBook($("#book-search").value);
  });
  $("#book-search").addEventListener("input", event => {
    if (event.target.value.trim().length > 1) searchBook(event.target.value);
  });
}

function setupTheme() {
  if (localStorage.getItem("bookroom-theme") === "dark") {
    document.body.classList.add("dark");
  }
  const toggle = $("#theme-toggle");
  if (!toggle) return;
  toggle.addEventListener("click", () => {
    document.body.classList.toggle("dark");
    localStorage.setItem(
      "bookroom-theme",
      document.body.classList.contains("dark") ? "dark" : "light"
    );
  });
}

document.addEventListener("click", event => {
  const close = event.target.closest("[data-close]");
  if (!close) return;
  if (close.dataset.close === "settings") $("#settings-popover").hidden = true;
  if (close.dataset.close === "assistant") $("#assistant-panel").hidden = true;
});

document.addEventListener("DOMContentLoaded", () => {
  setupTheme();
  setupSettings();
  setupAssistant();
  renderLandingList();
  initReader();

  const previous = $("#previous-chapter");
  const next = $("#next-chapter");
  if (previous) previous.addEventListener("click", () => openChapter(current - 1));
  if (next) next.addEventListener("click", () => openChapter(current + 1));
});