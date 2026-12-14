const TOKEN_KEY = "bookroom.import.token.v1";
const config = window.BOOKROOM_CONFIG || {};
const configuredBase = String(config.importApiBase || config.assistantApiBase || "").trim();

const elements = {
  state: document.querySelector("#import-server-state"),
  error: document.querySelector("#import-error"),
  shell: document.querySelector("#import-shell"),
  form: document.querySelector("#import-form"),
  tabs: [...document.querySelectorAll("[data-source]")],
  panels: [...document.querySelectorAll(".import-panel")],
  fileDrop: document.querySelector("#file-drop"),
  filesInput: document.querySelector("#import-files"),
  fileList: document.querySelector("#import-file-list"),
  exportDrop: document.querySelector("#export-drop"),
  exportInput: document.querySelector("#import-export-files"),
  exportList: document.querySelector("#import-export-list"),
  urls: document.querySelector("#import-urls"),
  target: document.querySelector("#import-target"),
  token: document.querySelector("#import-token"),
  tokenDetails: document.querySelector(".import-token"),
  previewButton: document.querySelector("#import-preview-button"),
  status: document.querySelector("#import-status"),
  preview: document.querySelector("#import-preview"),
  previewBack: document.querySelector("#preview-back"),
  targetNote: document.querySelector("#preview-target-note"),
  title: document.querySelector("#preview-title"),
  author: document.querySelector("#preview-author"),
  slug: document.querySelector("#preview-slug"),
  genre: document.querySelector("#preview-genre"),
  description: document.querySelector("#preview-description"),
  summary: document.querySelector("#preview-summary"),
  warnings: document.querySelector("#preview-warnings"),
  chapters: document.querySelector("#preview-chapters"),
  selectAll: document.querySelector("#select-all-chapters"),
  selectNone: document.querySelector("#select-no-chapters"),
  saveButton: document.querySelector("#import-save-button"),
  saveCount: document.querySelector("#save-count"),
  saveStatus: document.querySelector("#save-status"),
  success: document.querySelector("#import-success"),
  successSummary: document.querySelector("#success-summary"),
  successBook: document.querySelector("#success-book-link"),
  successRead: document.querySelector("#success-read-link"),
  successLibrary: document.querySelector("#success-library-link"),
  successLocation: document.querySelector("#success-location-note"),
  importAnother: document.querySelector("#import-another")
};

let activeSource = "files";
let providers = null;
let selectedFiles = { files: [], export: [] };
let currentPreview = null;
let busy = false;

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function rootURL(path = "") {
  if (configuredBase) {
    const root = configuredBase.endsWith("/") ? configuredBase : `${configuredBase}/`;
    return new URL(path, root).href;
  }
  return new URL(path, document.baseURI).href;
}

function apiURL(path) {
  return rootURL(`api/import/${path}`);
}

function sessionToken() {
  return elements.token?.value.trim() || "";
}

function setToken(value) {
  try {
    if (value) sessionStorage.setItem(TOKEN_KEY, value);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // A blocked session store only means the token is not remembered.
  }
}

function loadToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

function showError(message) {
  if (!elements.error) return;
  elements.error.textContent = message;
  elements.error.hidden = !message;
}

function clearError() {
  if (elements.error) {
    elements.error.textContent = "";
    elements.error.hidden = true;
  }
}

function setState(message, state) {
  if (!elements.state) return;
  elements.state.textContent = message;
  elements.state.dataset.state = state;
}

function setBusy(next, label = "") {
  busy = next;
  if (elements.previewButton) {
    elements.previewButton.disabled = next || !serverUsable();
    elements.previewButton.setAttribute("aria-busy", String(next));
  }
  if (elements.saveButton) {
    elements.saveButton.disabled = next;
    elements.saveButton.setAttribute("aria-busy", String(next));
  }
  if (elements.status) elements.status.textContent = label;
}

function serverUsable() {
  if (!providers || providers.auth === "disabled") return false;
  if (providers.requiresToken && !sessionToken()) return false;
  return true;
}

function refreshReadyState() {
  if (!providers) return;
  if (providers.auth === "disabled") {
    setState("The import server has writes disabled. Set IMPORT_TOKEN on the server.", "offline");
  } else if (providers.requiresToken && !sessionToken()) {
    setState("Import server found. Enter its import token under Server access.", "ready");
  } else {
    const localNote = providers.auth === "local-only"
      ? " Writes are limited to the server machine unless IMPORT_TOKEN is set."
      : "";
    setState(`Import server ready.${localNote}`, "ready");
  }
  if (elements.previewButton) elements.previewButton.disabled = busy || !serverUsable();
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 120_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function responseMessage(response) {
  try {
    const data = await response.json();
    return data?.error?.message || data?.message || `The import server returned HTTP ${response.status}.`;
  } catch {
    return `The import server returned HTTP ${response.status}.`;
  }
}

function authHeaders(extra = {}) {
  const headers = { ...extra };
  const token = sessionToken();
  if (token) headers["x-import-token"] = token;
  return headers;
}

async function loadProviders() {
  try {
    const response = await fetchWithTimeout(apiURL("providers"), {
      headers: { accept: "application/json" }
    }, 7000);
    if (!response.ok) throw new Error("No import server.");
    const data = await response.json();
    if (!data || data.available !== true) throw new Error("No import server.");
    providers = data;
    if (data.requiresToken && elements.tokenDetails) elements.tokenDetails.open = true;
    refreshReadyState();
    loadTargets();
  } catch {
    providers = null;
    setState(
      "No writable import server answered here. GitHub Pages is static and cannot store imported chapters. Run the Node server from the repository and point importApiBase at it if this page is hosted elsewhere.",
      "offline"
    );
    if (elements.previewButton) elements.previewButton.disabled = true;
  }
}

async function loadTargets() {
  if (!elements.target) return;
  const previous = elements.target.value;
  const options = ['<option value="">New novel</option>'];
  try {
    const response = await fetchWithTimeout(apiURL("library"), {
      headers: authHeaders({ accept: "application/json" })
    }, 7000);
    if (!response.ok) throw new Error("The import server did not list its library.");
    const data = await response.json();
    for (const book of data.novels || []) {
      const count = Number(book.chapterCount) || 0;
      options.push(
        `<option value="${escapeHTML(book.slug)}">${escapeHTML(book.title)} · ${count} chapter${count === 1 ? "" : "s"}</option>`
      );
    }
  } catch {
    // Without an authorized server library only a new novel can be chosen.
  }
  elements.target.innerHTML = options.join("");
  if ([...elements.target.options].some(option => option.value === previous)) {
    elements.target.value = previous;
  }
}

function sourceElements(source) {
  return source === "export"
    ? { input: elements.exportInput, list: elements.exportList }
    : { input: elements.filesInput, list: elements.fileList };
}

function fileSize(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  if (value >= 1024) return `${Math.round(value / 1024)} KB`;
  return `${value} B`;
}

function renderFileList(source) {
  const { list } = sourceElements(source);
  if (!list) return;
  const files = selectedFiles[source] || [];
  list.innerHTML = files.map(file => `
    <li>
      <strong>${escapeHTML(file.name)}</strong>
      <span>${fileSize(file.size)}</span>
    </li>
  `).join("");
}

function setFiles(source, fileList) {
  selectedFiles[source] = [...fileList].filter(file => file && typeof file.name === "string");
  renderFileList(source);
  clearError();
}

function chooseSource(source) {
  activeSource = source;
  for (const tab of elements.tabs) {
    const selected = tab.dataset.source === source;
    tab.classList.toggle("is-selected", selected);
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  for (const panel of elements.panels) {
    panel.hidden = panel.id !== `panel-${source}`;
  }
  clearError();
}

function wireDropZone(zone, source) {
  if (!zone) return;
  const input = sourceElements(source).input;
  input?.addEventListener("change", () => setFiles(source, input.files || []));
  for (const eventName of ["dragenter", "dragover"]) {
    zone.addEventListener(eventName, event => {
      event.preventDefault();
      zone.classList.add("is-dragging");
    });
  }
  for (const eventName of ["dragleave", "drop"]) {
    zone.addEventListener(eventName, event => {
      event.preventDefault();
      zone.classList.remove("is-dragging");
    });
  }
  zone.addEventListener("drop", event => {
    const dropped = event.dataTransfer?.files;
    if (dropped?.length) setFiles(source, dropped);
  });
}

function sourceRequest() {
  const targetSlug = elements.target?.value || "";
  if (activeSource === "web") {
    const urls = String(elements.urls?.value || "")
      .split(/\r?\n/)
      .map(value => value.trim())
      .filter(Boolean);
    if (!urls.length) throw new Error("Enter at least one public page address.");
    return {
      url: apiURL("preview"),
      options: {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          sourceType: "web",
          urls,
          targetSlug,
          providerId: "public-web"
        })
      }
    };
  }

  const files = selectedFiles[activeSource] || [];
  if (!files.length) {
    throw new Error(activeSource === "export" ? "Choose a JSON or CSV export." : "Choose at least one book or chapter file.");
  }
  const form = new FormData();
  form.set("sourceType", activeSource === "export" ? "export" : "files");
  form.set("targetSlug", targetSlug);
  for (const file of files) form.append("files", file, file.name);
  return {
    url: apiURL("preview"),
    options: {
      method: "POST",
      headers: authHeaders(),
      body: form
    }
  };
}

async function previewImport(event) {
  event.preventDefault();
  if (busy) return;
  clearError();
  if (!serverUsable()) {
    showError("The import server is not ready. Check the connection message and the import token.");
    return;
  }

  let request;
  try {
    request = sourceRequest();
  } catch (error) {
    showError(error.message);
    return;
  }

  setBusy(true, "Reading the source and detecting chapters…");
  try {
    const response = await fetchWithTimeout(request.url, request.options);
    if (!response.ok) {
      const message = await responseMessage(response);
      if (response.status === 401 && elements.tokenDetails) elements.tokenDetails.open = true;
      throw new Error(message);
    }
    const preview = await response.json();
    currentPreview = preview;
    renderPreview(preview);
  } catch (error) {
    showError(
      error?.name === "AbortError"
        ? "The preview took too long. Try a smaller file or fewer pages."
        : error?.message || "The import preview could not be created."
    );
  } finally {
    setBusy(false, "");
  }
}

function previewFieldDisabled(disabled) {
  for (const field of [elements.title, elements.author, elements.slug, elements.genre, elements.description]) {
    if (field) field.disabled = disabled;
  }
}

function renderSummary(preview) {
  const chapters = preview.chapters || [];
  const selected = chapters.filter(chapter => chapter.includeDefault).length;
  const words = chapters.reduce((total, chapter) => total + (Number(chapter.wordCount) || 0), 0);
  const summary = preview.summary || {};
  const chips = [
    `<span class="preview-chip is-strong">${chapters.length} chapter${chapters.length === 1 ? "" : "s"}</span>`,
    `<span class="preview-chip">${words.toLocaleString()} words</span>`,
    `<span class="preview-chip">${selected} selected</span>`
  ];
  if (preview.target) {
    chips.push(`<span class="preview-chip">Adding to ${escapeHTML(preview.target.title)}</span>`);
  }
  if (summary.duplicateCount) {
    chips.push(`<span class="preview-chip is-warning">${summary.duplicateCount} duplicate${summary.duplicateCount === 1 ? "" : "s"}</span>`);
  }
  if (summary.unidentifiedCount) {
    chips.push(`<span class="preview-chip is-warning">${summary.unidentifiedCount} without a heading</span>`);
  }
  if (summary.missingRanges?.length) {
    chips.push(`<span class="preview-chip is-warning">Missing ${escapeHTML(summary.missingRanges.join(", "))}</span>`);
  }
  if (summary.numberAdjustedCount) {
    chips.push(`<span class="preview-chip">${summary.numberAdjustedCount} renumbered</span>`);
  }
  elements.summary.innerHTML = chips.join("");
  elements.warnings.innerHTML = (preview.warnings || [])
    .map(message => `<li>${escapeHTML(message)}</li>`)
    .join("");
}

function chapterBadges(chapter) {
  const badges = [];
  if (chapter.duplicate) {
    badges.push('<span class="preview-badge is-warning">Duplicate</span>');
  }
  if (chapter.unidentified) {
    badges.push('<span class="preview-badge is-warning">No heading</span>');
  }
  if (chapter.numberAdjusted) {
    badges.push('<span class="preview-badge">Renumbered</span>');
  }
  if (chapter.detectedNumber !== null && chapter.detectedNumber !== chapter.number) {
    badges.push(`<span class="preview-badge">Detected ${escapeHTML(chapter.detectedNumber)}</span>`);
  }
  if (chapter.wordCount === 0) {
    badges.push('<span class="preview-badge is-warning">Empty</span>');
  }
  return badges.join("");
}

function renderChapters(preview) {
  elements.chapters.innerHTML = (preview.chapters || []).map((chapter, index) => `
    <li class="preview-chapter${chapter.includeDefault ? "" : " is-excluded"}" data-chapter-row="${escapeHTML(chapter.id)}" style="--row-i:${Math.min(index, 10)}">
      <input type="checkbox" data-chapter-include ${chapter.includeDefault ? "checked" : ""}
        aria-label="Include ${escapeHTML(chapter.title)}">
      <input class="preview-chapter-number" type="number" min="0" max="1000000" step="1"
        value="${escapeHTML(chapter.number)}" data-chapter-number
        aria-label="Chapter number for ${escapeHTML(chapter.title)}">
      <input class="preview-chapter-title" type="text" maxlength="240"
        value="${escapeHTML(chapter.title)}" data-chapter-title
        aria-label="Chapter title for chapter ${escapeHTML(chapter.number)}">
      <div class="preview-chapter-info">
        ${chapterBadges(chapter)}
        ${chapter.sourceName ? `<span class="preview-source">${escapeHTML(chapter.sourceName)}</span>` : ""}
      </div>
      ${chapter.excerpt ? `<span class="preview-chapter-excerpt">${escapeHTML(chapter.excerpt)}</span>` : ""}
      ${chapter.notes?.length
        ? `<div class="preview-chapter-notes">${chapter.notes.map(note => `<span>${escapeHTML(note)}</span>`).join("")}</div>`
        : ""}
    </li>
  `).join("");
  updateSaveCount();
}

function updateSaveCount() {
  const selected = [...elements.chapters.querySelectorAll("[data-chapter-include]")]
    .filter(input => input.checked).length;
  if (elements.saveCount) {
    elements.saveCount.textContent = `${selected} chapter${selected === 1 ? "" : "s"}`;
  }
}

function setChapterSelection(checked) {
  for (const input of elements.chapters.querySelectorAll("[data-chapter-include]")) {
    input.checked = checked;
    input.closest(".preview-chapter")?.classList.toggle("is-excluded", !checked);
  }
  updateSaveCount();
}

function renderPreview(preview) {
  clearError();
  elements.shell.hidden = true;
  elements.success.hidden = true;
  elements.preview.hidden = false;

  elements.title.value = preview.book?.title || "";
  elements.author.value = preview.book?.author || "";
  elements.slug.value = preview.book?.slug || "";
  elements.genre.value = preview.book?.genre || "";
  elements.description.value = preview.book?.description || "";

  const readOnly = Boolean(preview.target);
  previewFieldDisabled(readOnly);
  elements.targetNote.hidden = !readOnly;
  if (readOnly) {
    elements.targetNote.textContent = `Adding chapters to “${preview.target.title}”. Existing chapters, book details and prose stay unchanged. Chapter numbers must not collide with existing numbers: ${preview.target.existingChapterNumbers.join(", ") || "none"}.`;
  }

  renderSummary(preview);
  renderChapters(preview);
  elements.preview.scrollIntoView({
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    block: "start"
  });
}

function corrections() {
  return [...elements.chapters.querySelectorAll("[data-chapter-row]")].map(row => ({
    id: row.dataset.chapterRow,
    include: row.querySelector("[data-chapter-include]")?.checked === true,
    number: Number(row.querySelector("[data-chapter-number]")?.value),
    title: row.querySelector("[data-chapter-title]")?.value || ""
  }));
}

async function saveImport() {
  if (busy || !currentPreview) return;
  clearError();
  elements.saveStatus.textContent = "Saving chapter files and updating the library…";
  setBusy(true, elements.saveStatus.textContent);
  try {
    const response = await fetchWithTimeout(apiURL("save"), {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        previewId: currentPreview.previewId,
        book: {
          title: elements.title.value,
          author: elements.author.value,
          slug: elements.slug.value,
          genre: elements.genre.value,
          description: elements.description.value
        },
        chapters: corrections()
      })
    });
    if (!response.ok) throw new Error(await responseMessage(response));
    const result = await response.json();
    showSuccess(result);
  } catch (error) {
    showError(
      error?.name === "AbortError"
        ? "Saving took too long. The server may still have completed it; check the library before retrying."
        : error?.message || "The chapters could not be saved."
    );
    elements.saveStatus.textContent = "";
  } finally {
    setBusy(false, "");
  }
}

function showSuccess(result) {
  elements.preview.hidden = true;
  elements.shell.hidden = true;
  elements.success.hidden = false;
  const count = result.addedChapters?.length || 0;
  const title = result.novel?.title || elements.title.value || "Novel";
  elements.successSummary.textContent = `${count} chapter${count === 1 ? "" : "s"} saved to “${title}”. The book is in the library and its text is available to the reading assistant after the library refresh.`;
  const slug = result.novel?.slug || currentPreview?.book?.slug || "";
  const firstChapter = result.addedChapters?.[0]?.number;
  elements.successBook.href = rootURL(`book.html?novel=${encodeURIComponent(slug)}`);
  elements.successRead.href = rootURL(
    firstChapter === undefined
      ? `reader.html?novel=${encodeURIComponent(slug)}`
      : `reader.html?novel=${encodeURIComponent(slug)}&chapter=${encodeURIComponent(firstChapter)}`
  );
  elements.successLibrary.href = rootURL("");
  const differentOrigin = configuredBase && new URL(configuredBase).origin !== location.origin;
  elements.successLocation.hidden = !differentOrigin;
  if (differentOrigin) {
    elements.successLocation.textContent = "The imported files live on the import server. These links open that server's library; a separate static copy of this site will not receive new novel files.";
  }
  if (result.libraryRefreshed === false) {
    showError("The files were saved, but the running library cache did not refresh. Restart the server before reading the imported chapters.");
  }
  elements.success.scrollIntoView({
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    block: "start"
  });
}

function resetImporter() {
  currentPreview = null;
  selectedFiles = { files: [], export: [] };
  if (elements.form) elements.form.reset();
  if (elements.filesInput) elements.filesInput.value = "";
  if (elements.exportInput) elements.exportInput.value = "";
  if (elements.token) elements.token.value = sessionToken();
  renderFileList("files");
  renderFileList("export");
  elements.success.hidden = true;
  elements.preview.hidden = true;
  elements.shell.hidden = false;
  elements.chapters.innerHTML = "";
  elements.summary.innerHTML = "";
  elements.warnings.innerHTML = "";
  chooseSource("files");
  clearError();
  refreshReadyState();
  loadTargets();
  elements.filesInput?.focus({ preventScroll: true });
}

function wire() {
  for (const tab of elements.tabs) {
    tab.addEventListener("click", () => chooseSource(tab.dataset.source));
    tab.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const index = elements.tabs.indexOf(tab);
      const direction = event.key === "ArrowRight" ? 1 : -1;
      const next = elements.tabs[(index + direction + elements.tabs.length) % elements.tabs.length];
      chooseSource(next.dataset.source);
      next.focus();
    });
  }

  wireDropZone(elements.fileDrop, "files");
  wireDropZone(elements.exportDrop, "export");
  elements.form?.addEventListener("submit", previewImport);
  elements.previewBack?.addEventListener("click", () => {
    elements.preview.hidden = true;
    elements.shell.hidden = false;
    clearError();
    elements.form?.scrollIntoView({ block: "start" });
  });
  elements.selectAll?.addEventListener("click", () => setChapterSelection(true));
  elements.selectNone?.addEventListener("click", () => setChapterSelection(false));
  elements.chapters?.addEventListener("change", event => {
    if (event.target.matches("[data-chapter-include]")) {
      event.target.closest(".preview-chapter")?.classList.toggle("is-excluded", !event.target.checked);
      updateSaveCount();
    }
  });
  elements.saveButton?.addEventListener("click", saveImport);
  elements.importAnother?.addEventListener("click", resetImporter);
  elements.token?.addEventListener("input", () => {
    setToken(sessionToken());
    refreshReadyState();
  });
  elements.token?.addEventListener("change", () => {
    if (providers && serverUsable()) loadTargets();
  });

  if (elements.token) elements.token.value = loadToken();
}

wire();
loadProviders();
