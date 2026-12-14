import { coverURL } from "./data.js";

export function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

export function coverMarkup(book, { className = "" } = {}) {
  const url = coverURL(book);
  if (url) {
    return `<div class="book-cover ${className}"><img src="${escapeHTML(url.href)}" alt=""></div>`;
  }
  return `
    <div class="book-cover book-cover-placeholder ${className}" aria-hidden="true">
      <span class="cover-rule"></span>
      <span class="cover-title">${escapeHTML(book.title)}</span>
      <span class="cover-rule"></span>
    </div>
  `;
}

export function formatPercent(value) {
  const rounded = Math.round(Number(value) || 0);
  return `${Math.min(100, Math.max(0, rounded))}%`;
}

export function progressMarkup(percent, label = "Reading progress") {
  return `
    <div class="progress-line" role="progressbar" aria-label="${escapeHTML(label)}"
      aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent)}">
      <span style="width:${Math.min(100, Math.max(0, percent))}%"></span>
    </div>
  `;
}
