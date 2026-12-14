import { randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { parseMarkdown } from "../../shared/markdown.js";
import {
  ImportError,
  fingerprintText,
  normalizeNewlines,
  prepareChapters,
  renderChapterMarkdown,
  slugify,
  splitTextIntoChapters,
  titleFromFilename,
  uniqueSlug
} from "./detect.js";
import { parseUploadedFiles } from "./formats.js";
import {
  createWebProviderRegistry,
  readingAppProviderDescriptors,
  requireWebProvider,
  webProviderDescriptors
} from "./providers.js";

const DEFAULT_LIMITS = {
  maxBytes: 50 * 1024 * 1024,
  maxFiles: 250,
  maxChapters: 2000,
  maxDecompressedBytes: 160 * 1024 * 1024
};

const PREVIEW_LIMIT = 20;

function cleanText(value, maxLength) {
  return normalizeNewlines(value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function isLoopback(address) {
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1"
  );
}

function sameToken(provided, expected) {
  if (!provided || !expected) return false;
  const left = Buffer.from(String(provided));
  const right = Buffer.from(String(expected));
  return left.length === right.length && timingSafeEqual(left, right);
}

async function readJsonFile(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT" && fallback !== undefined) return fallback;
    throw error;
  }
}

async function atomicWrite(file, content) {
  const temporary = `${file}.tmp-${randomUUID()}`;
  try {
    await fs.writeFile(temporary, content, { encoding: "utf8", flag: "w" });
    await fs.rename(temporary, file);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

function chapterBodyForFingerprint(source) {
  const parsed = parseMarkdown(source);
  return parsed.blocks
    .map(block => (block.type === "scene-break" ? block.marker : block.text || ""))
    .filter(Boolean)
    .join("\n\n");
}

function pathInside(directory, candidate) {
  const root = path.resolve(directory);
  const target = path.resolve(candidate);
  return target === root || target.startsWith(`${root}${path.sep}`);
}

function validateChapterFile(relative) {
  const value = String(relative ?? "");
  if (!value || value.startsWith("/") || value.split("/").includes("..")) {
    throw new ImportError("An existing chapter path is invalid.", {
      status: 409,
      code: "bad_library"
    });
  }
  return value;
}

function chapterFileName(number, title, usedNames) {
  const base = slugify(title, "chapter").slice(0, 48) || "chapter";
  const prefix = String(number).padStart(4, "0");
  let name = `${prefix}-${base}.md`;
  let suffix = 2;
  while (usedNames.has(name)) {
    name = `${prefix}-${base}-${suffix}.md`;
    suffix += 1;
  }
  usedNames.add(name);
  return name;
}

function insertChapter(existing, chapter) {
  const index = existing.findIndex(item => {
    const number = Number(item?.number);
    return Number.isFinite(number) && number > chapter.number;
  });
  if (index < 0) existing.push(chapter);
  else existing.splice(index, 0, chapter);
}

export function createImporterService({
  rootDirectory,
  libraryStore,
  config = {},
  fetchImpl = globalThis.fetch,
  allowPrivateHosts = false,
  now = () => Date.now()
} = {}) {
  const root = path.resolve(rootDirectory || ".");
  const novelsRoot = path.join(root, "novels");
  const indexPath = path.join(novelsRoot, "index.json");
  const previews = new Map();
  const limits = {
    ...DEFAULT_LIMITS,
    maxBytes: config.maxImportBytes || DEFAULT_LIMITS.maxBytes,
    maxFiles: config.maxImportFiles || DEFAULT_LIMITS.maxFiles,
    maxChapters: config.maxImportChapters || DEFAULT_LIMITS.maxChapters,
    maxDecompressedBytes:
      config.maxImportDecompressedBytes || DEFAULT_LIMITS.maxDecompressedBytes
  };
  const previewTtlMs = config.importPreviewTtlMs || 30 * 60 * 1000;
  const webProviders = createWebProviderRegistry({
    fetchImpl,
    allowPrivateHosts,
    maxBytes: Math.min(limits.maxBytes, 8 * 1024 * 1024),
    maxUrls: Math.min(limits.maxFiles, 250)
  });
  let saveQueue = Promise.resolve();

  function describe() {
    return {
      available: true,
      sourceTypes: ["files", "web", "export"],
      formats: [
        { id: "epub", label: "EPUB", sourceTypes: ["files"] },
        { id: "pdf", label: "PDF", sourceTypes: ["files"] },
        { id: "docx", label: "DOCX", sourceTypes: ["files"] },
        { id: "txt", label: "TXT", sourceTypes: ["files"] },
        { id: "markdown", label: "Markdown", sourceTypes: ["files"] },
        { id: "zip", label: "ZIP of chapter files", sourceTypes: ["files"] },
        { id: "json", label: "JSON reading-app export", sourceTypes: ["export"] },
        { id: "csv", label: "CSV reading-app export", sourceTypes: ["export"] }
      ],
      webProviders: webProviderDescriptors(),
      readingAppProviders: readingAppProviderDescriptors(),
      auth: config.importToken
        ? "token"
        : config.importAllowLocal === false
          ? "disabled"
          : "local-only",
      requiresToken: Boolean(config.importToken),
      limits: {
        maxBytes: limits.maxBytes,
        maxFiles: limits.maxFiles,
        maxChapters: limits.maxChapters,
        maxDecompressedBytes: limits.maxDecompressedBytes,
        previewTtlMs
      }
    };
  }

  function assertAuthorized(request) {
    const expected = config.importToken ? String(config.importToken) : "";
    const provided = request?.headers?.["x-import-token"];
    if (expected) {
      if (!sameToken(provided, expected)) {
        throw new ImportError(
          "This import server requires its import token. Enter the server's IMPORT_TOKEN in the importer.",
          { status: 401, code: "import_token_required" }
        );
      }
      return;
    }
    if (config.importAllowLocal === false) {
      throw new ImportError(
        "Import writes are disabled. Set IMPORT_TOKEN on the server and enter it in the importer.",
        { status: 403, code: "import_disabled" }
      );
    }
    if (!isLoopback(request?.socket?.remoteAddress)) {
      throw new ImportError(
        "This import server only accepts writes from the same machine unless IMPORT_TOKEN is set.",
        { status: 403, code: "import_local_only" }
      );
    }
  }

  async function readIndex() {
    const raw = await readJsonFile(indexPath, { novels: [] });
    const novels = Array.isArray(raw?.novels) ? raw.novels : [];
    return { raw: raw && typeof raw === "object" ? raw : { novels: [] }, novels };
  }

  async function takenSlugs() {
    const { novels } = await readIndex();
    const taken = new Set(
      novels
        .map(entry => (entry && typeof entry.slug === "string" ? entry.slug : ""))
        .filter(Boolean)
    );
    try {
      const directories = await fs.readdir(novelsRoot, { withFileTypes: true });
      for (const entry of directories) {
        if (entry.isDirectory() && !entry.name.startsWith(".")) taken.add(entry.name);
      }
    } catch {
      // A library without a novels directory can still receive its first import.
    }
    return taken;
  }

  async function resolveExistingNovel(slug) {
    const requested = String(slug ?? "").trim();
    if (!requested) return null;
    const { novels } = await readIndex();
    const entry = novels.find(item => item?.slug === requested);
    if (!entry || typeof entry.path !== "string") {
      throw new ImportError("That novel is no longer in the library.", {
        status: 404,
        code: "missing_novel"
      });
    }

    const bookPath = path.resolve(root, entry.path);
    if (!pathInside(root, bookPath)) {
      throw new ImportError("That library entry has an unsafe path.", {
        status: 409,
        code: "bad_library"
      });
    }
    let raw;
    try {
      raw = JSON.parse(await fs.readFile(bookPath, "utf8"));
    } catch {
      throw new ImportError("That novel's book.json could not be read.", {
        status: 409,
        code: "bad_library"
      });
    }
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.chapters)) {
      throw new ImportError("That novel's book.json has no chapter list.", {
        status: 409,
        code: "bad_library"
      });
    }

    const bookDirectory = path.dirname(bookPath);
    const existingNumbers = [];
    const existingFingerprints = new Map();
    for (const chapter of raw.chapters) {
      const number = Number(chapter?.number);
      if (Number.isInteger(number)) existingNumbers.push(number);
      if (typeof chapter?.file !== "string") continue;
      const relative = validateChapterFile(chapter.file);
      const filePath = path.resolve(bookDirectory, relative);
      if (!pathInside(bookDirectory, filePath)) {
        throw new ImportError("An existing chapter path is unsafe.", {
          status: 409,
          code: "bad_library"
        });
      }
      let source;
      try {
        source = await fs.readFile(filePath, "utf8");
      } catch {
        continue;
      }
      const fingerprint = fingerprintText(chapterBodyForFingerprint(source));
      if (fingerprint) {
        existingFingerprints.set(fingerprint, {
          number,
          title: typeof chapter.title === "string" ? chapter.title : ""
        });
      }
    }

    return {
      slug: entry.slug,
      path: entry.path,
      bookPath,
      bookDirectory,
      raw,
      title: typeof raw.title === "string" ? raw.title : entry.slug,
      author: typeof raw.author === "string" ? raw.author : "",
      existingNumbers,
      existingFingerprints
    };
  }

  function buildPreviewResponse(preview) {
    return {
      previewId: preview.previewId,
      expiresAt: new Date(preview.expiresAt).toISOString(),
      sourceType: preview.sourceType,
      format: preview.format,
      provider: preview.provider,
      book: preview.book,
      target: preview.target
        ? {
            slug: preview.target.slug,
            title: preview.target.title,
            author: preview.target.author,
            existingChapterCount: preview.target.existingNumbers.length,
            existingChapterNumbers: preview.target.existingNumbers
          }
        : null,
      chapters: preview.chapters.map(chapter => {
        const { body, ...rest } = chapter;
        return rest;
      }),
      warnings: preview.warnings,
      summary: preview.summary
    };
  }

  async function buildPreview({ result, sourceType, targetSlug, provider = "" }) {
    const target = await resolveExistingNovel(targetSlug);
    const taken = target ? new Set() : await takenSlugs();

    let title = result.metadata?.title || "";
    if (!title && result.documents.length === 1) {
      title = titleFromFilename(result.documents[0].name);
    }
    title = title || "Untitled import";
    const author = result.metadata?.author || "";
    const description = result.metadata?.description || "";
    const book = target
      ? {
          title: target.title,
          author: target.author,
          slug: target.slug,
          description: typeof target.raw.description === "string" ? target.raw.description : "",
          genre: typeof target.raw.genre === "string" ? target.raw.genre : "",
          readOnly: true
        }
      : {
          title,
          author,
          slug: uniqueSlug(title, taken),
          description,
          genre: "",
          readOnly: false
        };

    const items = [];
    for (const document of result.documents) {
      const split = splitTextIntoChapters(document.text, {
        sourceName: document.name,
        titleFallback: titleFromFilename(document.name),
        titleHint: document.titleHint || "",
        numberHint: document.numberHint ?? null,
        forceSingleChapter: Boolean(document.forceSingleChapter)
      });
      items.push(...split);
    }
    if (!items.length) {
      throw new ImportError("No chapter text was found in this import.", {
        status: 400,
        code: "empty_import"
      });
    }

    const prepared = prepareChapters(items, {
      existingNumbers: target?.existingNumbers || [],
      existingFingerprints: target?.existingFingerprints || new Map(),
      maxChapters: limits.maxChapters
    });

    const warnings = [...(result.warnings || [])];
    if (!target && title === "Untitled import") {
      warnings.push("The book title could not be detected. Set it before saving.");
    }
    if (!author) {
      warnings.push("No author was detected. You can leave it blank or add one in the preview.");
    }
    if (prepared.summary.duplicateCount) {
      warnings.push(
        `${prepared.summary.duplicateCount} chapter${prepared.summary.duplicateCount === 1 ? " looks" : "s look"} like duplicate text and ${prepared.summary.duplicateCount === 1 ? "is" : "are"} unselected by default.`
      );
    }
    if (prepared.summary.unidentifiedCount) {
      warnings.push(
        `${prepared.summary.unidentifiedCount} section${prepared.summary.unidentifiedCount === 1 ? "" : "s"} had no reliable chapter heading. Check the preview before saving.`
      );
    }
    if (prepared.summary.missingRanges.length) {
      warnings.push(
        `Possible missing chapter number${prepared.summary.missingRanges.length === 1 ? "" : "s"}: ${prepared.summary.missingRanges.join(", ")}. No chapters are invented.`
      );
    }
    if (prepared.summary.numberAdjustedCount) {
      warnings.push(
        `${prepared.summary.numberAdjustedCount} chapter number${prepared.summary.numberAdjustedCount === 1 ? " was" : "s were"} adjusted so every saved chapter number is unique.`
      );
    }
    if (target) {
      warnings.push(
        `Chapters will be added to “${target.title}”. Existing chapters and their prose are not changed.`
      );
    }

    const previewId = randomUUID();
    const createdAt = now();
    const preview = {
      previewId,
      createdAt,
      expiresAt: createdAt + previewTtlMs,
      sourceType,
      format: result.format,
      provider:
        provider ||
        (sourceType === "web"
          ? "public-web"
          : sourceType === "export"
            ? "reading-app-export"
            : "file-upload"),
      book,
      target: target
        ? {
            slug: target.slug,
            title: target.title,
            author: target.author,
            bookPath: target.bookPath,
            bookDirectory: target.bookDirectory,
            existingNumbers: target.existingNumbers
          }
        : null,
      chapters: prepared.chapters,
      warnings: [...new Set(warnings)],
      summary: prepared.summary
    };

    for (const [id, entry] of previews) {
      if (entry.expiresAt <= createdAt) previews.delete(id);
    }
    while (previews.size >= PREVIEW_LIMIT) {
      previews.delete(previews.keys().next().value);
    }
    previews.set(previewId, preview);
    return buildPreviewResponse(preview);
  }

  async function previewUploads({ files, sourceType = "files", targetSlug = "" }) {
    if (!["files", "export"].includes(sourceType)) {
      throw new ImportError("Choose file upload or reading-app export for file sources.", {
        status: 400,
        code: "bad_source"
      });
    }
    const result = await parseUploadedFiles(files, {
      mode: sourceType === "export" ? "export" : "files",
      limits
    });
    return buildPreview({ result, sourceType, targetSlug });
  }

  async function previewWeb({ urls, targetSlug = "", providerId = "public-web" }) {
    const provider = requireWebProvider(webProviders, providerId);
    const result = await provider.run(urls);
    return buildPreview({
      result,
      sourceType: "web",
      targetSlug,
      provider: provider.descriptor.id
    });
  }

  async function listLibrary() {
    const { novels } = await readIndex();
    const books = [];
    for (const entry of novels) {
      const slug = typeof entry?.slug === "string" ? entry.slug : "";
      const relative = typeof entry?.path === "string" ? entry.path : "";
      if (!slug || !relative) continue;
      const bookPath = path.resolve(root, relative);
      if (!pathInside(root, bookPath)) continue;
      try {
        const book = JSON.parse(await fs.readFile(bookPath, "utf8"));
        if (!book || typeof book !== "object") continue;
        books.push({
          slug,
          title: typeof book.title === "string" && book.title.trim() ? book.title : slug,
          author: typeof book.author === "string" ? book.author : "",
          chapterCount: Array.isArray(book.chapters) ? book.chapters.length : 0
        });
      } catch {
        // One unreadable book should not hide the rest of the target list.
      }
    }
    books.sort((left, right) =>
      left.title.localeCompare(right.title, "en", { sensitivity: "base" })
    );
    return { novels: books };
  }

  async function performSave({ previewId, book = {}, chapters = [] }) {
    const preview = previews.get(String(previewId || ""));
    if (!preview || preview.expiresAt <= now()) {
      previews.delete(String(previewId || ""));
      throw new ImportError("That preview has expired. Run the preview again.", {
        status: 410,
        code: "preview_expired"
      });
    }

    const corrections = new Map();
    if (Array.isArray(chapters)) {
      for (const correction of chapters) {
        if (correction && typeof correction.id === "string") {
          corrections.set(correction.id, correction);
        }
      }
    }

    const selected = [];
    for (const chapter of preview.chapters) {
      const correction = corrections.get(chapter.id) || {};
      const include = correction.include === undefined ? chapter.includeDefault : Boolean(correction.include);
      if (!include) continue;
      const number = Number(correction.number ?? chapter.number);
      if (!Number.isInteger(number) || number < 0 || number > 1_000_000) {
        throw new ImportError(`“${chapter.title}” needs a whole chapter number of 0 or more.`, {
          status: 400,
          code: "bad_chapter_number"
        });
      }
      const title = cleanText(correction.title ?? chapter.title, 240) || "Untitled chapter";
      selected.push({
        id: chapter.id,
        number,
        title,
        body: chapter.body,
        sourceName: chapter.sourceName
      });
    }

    if (!selected.length) {
      throw new ImportError("Select at least one chapter to save.", {
        status: 400,
        code: "no_chapters"
      });
    }

    selected.sort((left, right) => left.number - right.number || left.id.localeCompare(right.id));
    const seenNumbers = new Set();
    for (const chapter of selected) {
      if (seenNumbers.has(chapter.number)) {
        throw new ImportError(`Chapter number ${chapter.number} is used more than once. Correct the numbers before saving.`, {
          status: 400,
          code: "duplicate_chapter_number"
        });
      }
      seenNumbers.add(chapter.number);
    }

    if (preview.target) {
      return saveAdditionalChapters(preview, selected);
    }
    return saveNewNovel(preview, selected, book);
  }

  async function saveNewNovel(preview, selected, corrections) {
    const title = cleanText(corrections.title || preview.book.title, 240);
    if (!title) {
      throw new ImportError("A book title is required before saving.", {
        status: 400,
        code: "missing_title"
      });
    }
    const slug = slugify(corrections.slug || preview.book.slug || title);
    if (!slug) {
      throw new ImportError("A valid library slug is required.", {
        status: 400,
        code: "bad_slug"
      });
    }
    const taken = await takenSlugs();
    if (taken.has(slug)) {
      throw new ImportError(
        `The library slug “${slug}” is already in use. Choose another slug in the preview.`,
        { status: 409, code: "slug_taken" }
      );
    }

    const author = cleanText(corrections.author ?? preview.book.author, 200);
    const description = cleanText(corrections.description ?? preview.book.description, 1000);
    const genre = cleanText(corrections.genre ?? preview.book.genre, 80);
    const temporaryDirectory = path.join(novelsRoot, `.import-tmp-${randomUUID()}`);
    const finalDirectory = path.join(novelsRoot, slug);

    try {
      await fs.mkdir(path.join(temporaryDirectory, "chapters"), { recursive: true });
      const usedNames = new Set();
      const chapterEntries = [];
      for (const chapter of selected) {
        const name = chapterFileName(chapter.number, chapter.title, usedNames);
        await fs.writeFile(
          path.join(temporaryDirectory, "chapters", name),
          renderChapterMarkdown(chapter.title, chapter.body),
          "utf8"
        );
        chapterEntries.push({
          number: chapter.number,
          title: chapter.title,
          file: `chapters/${name}`
        });
      }

      const bookData = {
        title,
        author,
        description,
        genre,
        chapters: chapterEntries
      };
      await fs.writeFile(
        path.join(temporaryDirectory, "book.json"),
        `${JSON.stringify(bookData, null, 2)}\n`,
        "utf8"
      );

      await fs.mkdir(novelsRoot, { recursive: true });
      try {
        await fs.access(finalDirectory);
        throw new ImportError(`The library folder “${slug}” already exists.`, {
          status: 409,
          code: "slug_taken"
        });
      } catch (error) {
        if (error instanceof ImportError) throw error;
        if (error?.code !== "ENOENT") throw error;
      }

      await fs.rename(temporaryDirectory, finalDirectory);

      const index = await readIndex();
      const nextIndex = {
        ...index.raw,
        novels: [
          ...index.novels,
          { slug, path: `novels/${slug}/book.json` }
        ]
      };
      try {
        await atomicWrite(indexPath, `${JSON.stringify(nextIndex, null, 2)}\n`);
      } catch (error) {
        await fs.rm(finalDirectory, { recursive: true, force: true }).catch(() => {});
        throw new ImportError("The novel was written but the library index could not be updated.", {
          status: 500,
          code: "index_write_failed"
        });
      }

      let libraryRefreshed = true;
      if (typeof libraryStore?.reload === "function") {
        try {
          await libraryStore.reload();
        } catch {
          libraryRefreshed = false;
        }
      }

      return {
        ok: true,
        target: null,
        novel: { slug, title },
        addedChapters: selected.map(chapter => ({
          number: chapter.number,
          title: chapter.title
        })),
        libraryRefreshed,
        warnings: libraryRefreshed
          ? []
          : ["The files were saved, but the running library cache did not refresh. Restart the server to load it."]
      };
    } catch (error) {
      await fs.rm(temporaryDirectory, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  async function saveAdditionalChapters(preview, selected) {
    const target = await resolveExistingNovel(preview.target.slug);
    if (!target) {
      throw new ImportError("The target novel is no longer available.", {
        status: 404,
        code: "missing_novel"
      });
    }
    const currentNumbers = new Set(target.existingNumbers);
    for (const chapter of selected) {
      if (currentNumbers.has(chapter.number)) {
        throw new ImportError(
          `Chapter number ${chapter.number} already exists in “${target.title}”. Change the imported chapter number before saving.`,
          { status: 409, code: "chapter_number_exists" }
        );
      }
    }

    const raw = target.raw;
    const existingChapters = raw.chapters;
    const firstFile =
      existingChapters.find(chapter => typeof chapter?.file === "string")?.file || "chapters/placeholder.md";
    const chapterDirectory = path.posix.dirname(String(firstFile).replace(/\\/g, "/"));
    const destinationDirectory = path.resolve(
      target.bookDirectory,
      chapterDirectory === "." ? "chapters" : chapterDirectory
    );
    if (!pathInside(target.bookDirectory, destinationDirectory)) {
      throw new ImportError("The target novel has an unsafe chapter folder.", {
        status: 409,
        code: "bad_library"
      });
    }
    await fs.mkdir(destinationDirectory, { recursive: true });
    let usedNames;
    try {
      usedNames = new Set(await fs.readdir(destinationDirectory));
    } catch {
      usedNames = new Set();
    }

    const written = [];
    const newEntries = [];
    try {
      for (const chapter of selected) {
        const name = chapterFileName(chapter.number, chapter.title, usedNames);
        const filePath = path.join(destinationDirectory, name);
        await fs.writeFile(filePath, renderChapterMarkdown(chapter.title, chapter.body), {
          encoding: "utf8",
          flag: "wx"
        });
        written.push(filePath);
        const relative = path.posix.join(
          chapterDirectory === "." ? "" : chapterDirectory,
          name
        );
        newEntries.push({
          number: chapter.number,
          title: chapter.title,
          file: relative
        });
      }

      const updatedChapters = existingChapters.map(chapter => ({ ...chapter }));
      for (const entry of newEntries) insertChapter(updatedChapters, entry);
      const updatedRaw = { ...raw, chapters: updatedChapters };
      await atomicWrite(target.bookPath, `${JSON.stringify(updatedRaw, null, 2)}\n`);
    } catch (error) {
      await Promise.all(written.map(file => fs.rm(file, { force: true }).catch(() => {})));
      throw error;
    }

    let libraryRefreshed = true;
    if (typeof libraryStore?.reload === "function") {
      try {
        await libraryStore.reload();
      } catch {
        libraryRefreshed = false;
      }
    }

    return {
      ok: true,
      target: { slug: target.slug, title: target.title },
      novel: { slug: target.slug, title: target.title },
      addedChapters: selected.map(chapter => ({
        number: chapter.number,
        title: chapter.title
      })),
      libraryRefreshed,
      warnings: libraryRefreshed
        ? []
        : ["The files were saved, but the running library cache did not refresh. Restart the server to load it."]
    };
  }

  function save(args) {
    const task = saveQueue.then(() => performSave(args));
    saveQueue = task.catch(() => {});
    return task;
  }

  return {
    describe,
    assertAuthorized,
    previewUploads,
    previewWeb,
    listLibrary,
    save,
    limits
  };
}
