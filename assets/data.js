const libraryIndexCache = { value: null };

export class ContentError extends Error {
  constructor(message, { status = null, kind = "content" } = {}) {
    super(message);
    this.name = "ContentError";
    this.status = status;
    this.kind = kind;
  }
}

function siteURL(path) {
  const url = new URL(path, document.baseURI);
  if (url.origin !== location.origin) {
    throw new ContentError("The content path points to another site.", { kind: "path" });
  }
  return url;
}

async function fetchText(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      cache: "no-cache",
      signal: controller.signal
    });
    if (!response.ok) {
      throw new ContentError(
        response.status === 404 ? "That file could not be found." : "That file could not be loaded.",
        { status: response.status, kind: "http" }
      );
    }
    return await response.text();
  } catch (error) {
    if (error instanceof ContentError) throw error;
    if (error?.name === "AbortError") {
      throw new ContentError("Loading took too long. Check your connection and try again.", {
        kind: "timeout"
      });
    }
    throw new ContentError("That file could not be loaded. Check your connection and try again.", {
      kind: "network"
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function loadLibraryIndex({ refresh = false } = {}) {
  if (libraryIndexCache.value && !refresh) return libraryIndexCache.value;
  const raw = await fetchText(siteURL("novels/index.json"), 12000);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ContentError("The library index is not valid JSON.", { kind: "format" });
  }
  if (!data || !Array.isArray(data.novels)) {
    throw new ContentError("The library index does not list any novels.", { kind: "format" });
  }
  const novels = data.novels
    .filter(entry => entry && typeof entry.slug === "string" && typeof entry.path === "string")
    .map(entry => ({ slug: entry.slug, path: entry.path }));
  libraryIndexCache.value = { novels };
  return libraryIndexCache.value;
}

function normaliseBook(raw, entry) {
  if (!raw || typeof raw !== "object") {
    throw new ContentError("This book's information could not be read.", { kind: "format" });
  }
  if (typeof raw.title !== "string" || !raw.title.trim()) {
    throw new ContentError("This book has no title in its book.json file.", { kind: "format" });
  }
  if (!Array.isArray(raw.chapters) || !raw.chapters.length) {
    throw new ContentError("This book has no chapters listed.", { kind: "format" });
  }

  const seen = new Set();
  const chapters = raw.chapters.map((chapter, index) => {
    const number = Number.isInteger(chapter?.number) ? chapter.number : index + 1;
    const file = typeof chapter?.file === "string" ? chapter.file : "";
    if (!file || file.startsWith("/") || file.split("/").includes("..")) {
      throw new ContentError("A chapter path in book.json is invalid.", { kind: "format" });
    }
    if (seen.has(number)) {
      throw new ContentError("Two chapters use the same number in book.json.", { kind: "format" });
    }
    seen.add(number);
    return {
      number,
      title: typeof chapter.title === "string" ? chapter.title : "",
      file
    };
  });

  return {
    slug: entry.slug,
    path: entry.path,
    title: raw.title.trim(),
    description: typeof raw.description === "string" ? raw.description : "",
    genre: typeof raw.genre === "string" ? raw.genre : "",
    cover: typeof raw.cover === "string" ? raw.cover : "",
    chapters
  };
}

export async function loadBookEntry(entry) {
  const raw = await fetchText(siteURL(entry.path), 15000);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ContentError("That book's information is not valid JSON.", { kind: "format" });
  }
  return normaliseBook(data, entry);
}

export async function loadAllBooks() {
  const index = await loadLibraryIndex();
  if (!index.novels.length) {
    throw new ContentError("The library does not contain any novels yet.", { kind: "empty" });
  }
  return Promise.all(index.novels.map(loadBookEntry));
}

export async function loadBookBySlug(slug) {
  const index = await loadLibraryIndex();
  const entry = index.novels.find(item => item.slug === slug);
  if (!entry) {
    throw new ContentError("That novel is not in the library.", { status: 404, kind: "missing" });
  }
  return loadBookEntry(entry);
}

export function chapterURL(book, chapter) {
  const bookURL = siteURL(book.path);
  const url = new URL(chapter.file, bookURL);
  if (url.origin !== location.origin) {
    throw new ContentError("A chapter path points to another site.", { kind: "path" });
  }
  return url;
}

export function coverURL(book) {
  if (!book.cover || book.cover.startsWith("/") || book.cover.split("/").includes("..")) {
    return null;
  }
  try {
    return new URL(book.cover, siteURL(book.path));
  } catch {
    return null;
  }
}

export async function fetchChapterText(book, chapter) {
  return fetchText(chapterURL(book, chapter), 20000);
}

export function readerHref(book, chapter, { resume = false, paragraph = null } = {}) {
  const url = new URL("reader.html", document.baseURI);
  url.searchParams.set("novel", book.slug);
  url.searchParams.set("chapter", String(chapter.number));
  if (resume) url.searchParams.set("resume", "1");
  if (Number.isInteger(paragraph)) {
    url.searchParams.set("p", String(paragraph));
    url.searchParams.set("highlight", "1");
  }
  return url.href;
}

export function bookHref(slug) {
  const url = new URL("book.html", document.baseURI);
  url.searchParams.set("novel", slug);
  return url.href;
}
