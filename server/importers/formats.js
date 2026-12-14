import path from "node:path";

import JSZip from "jszip";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

import { countWords } from "../../shared/markdown.js";
import {
  ImportError,
  naturalCompare,
  numberFromFilename,
  parseChapterHeading,
  parseNumberToken,
  titleFromFilename
} from "./detect.js";
import { decodeEntities, htmlToText } from "./html.js";

const TEXT_EXTENSIONS = new Set([".txt", ".text", ".md", ".markdown", ".mdown"]);
const EXPORT_EXTENSIONS = new Set([".json", ".csv"]);
const ZIP_TEXT_EXTENSIONS = new Set([...TEXT_EXTENSIONS, ".html", ".htm", ".xhtml"]);
const DEFAULT_LIMITS = {
  maxBytes: 50 * 1024 * 1024,
  maxFiles: 250,
  maxChapters: 2000,
  maxDecompressedBytes: 160 * 1024 * 1024
};

export function fileExtension(name) {
  return path.extname(String(name ?? "").toLowerCase());
}

export function isExportFilename(name) {
  return EXPORT_EXTENSIONS.has(fileExtension(name));
}

function startsWithBytes(buffer, bytes) {
  if (buffer.length < bytes.length) return false;
  return bytes.every((value, index) => buffer[index] === value);
}

export function detectFileKind(file) {
  const extension = fileExtension(file.name);
  const buffer = Buffer.from(file.buffer);
  if (extension === ".epub") return "epub";
  if (extension === ".docx") return "docx";
  if (extension === ".pdf" || startsWithBytes(buffer, [0x25, 0x50, 0x44, 0x46])) {
    return "pdf";
  }
  if (extension === ".zip" || startsWithBytes(buffer, [0x50, 0x4b, 0x03, 0x04])) {
    return "zip";
  }
  if (EXPORT_EXTENSIONS.has(extension)) return extension.slice(1);
  if (TEXT_EXTENSIONS.has(extension)) return "text";
  return "unsupported";
}

export function decodeTextBuffer(buffer) {
  const bytes = Buffer.from(buffer);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder("windows-1252").decode(bytes);
    } catch {
      return bytes.toString("utf8");
    }
  }
}

function parseYamlScalar(value) {
  return String(value ?? "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
}

export function metadataFromText(text) {
  const normalized = String(text ?? "").replace(/\r\n?/g, "\n");
  const metadata = { title: "", author: "" };
  let body = normalized;
  const frontMatter = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (frontMatter) {
    for (const line of frontMatter[1].split("\n")) {
      const match = /^(title|author|creator)\s*:\s*(.+)$/i.exec(line.trim());
      if (!match) continue;
      if (match[1].toLowerCase() === "title" && !metadata.title) {
        metadata.title = parseYamlScalar(match[2]);
      }
      if (match[1].toLowerCase() !== "title" && !metadata.author) {
        metadata.author = parseYamlScalar(match[2]);
      }
    }
    body = normalized.slice(frontMatter[0].length);
  }
  return { metadata, text: body };
}

function attr(tag, name) {
  const match = new RegExp(
    `\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "i"
  ).exec(tag);
  return match ? decodeEntities(match[1] ?? match[2] ?? match[3] ?? "") : "";
}

function xmlText(xml, tagName) {
  const pattern = new RegExp(
    `<${tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b[^>]*>([\\s\\S]*?)<\\/${tagName.replace(
      /[.*+?^${}()|[\]\\]/g,
      "\\$&"
    )}>`,
    "i"
  );
  const match = pattern.exec(String(xml ?? ""));
  return match ? decodeEntities(match[1].replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim() : "";
}

function xmlTexts(xml, tagName) {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}>`, "gi");
  const values = [];
  for (const match of String(xml ?? "").matchAll(pattern)) {
    const value = decodeEntities(match[1].replace(/<[^>]*>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    if (value) values.push(value);
  }
  return values;
}

async function unzip(buffer, limits, label) {
  let archive;
  try {
    archive = await JSZip.loadAsync(Buffer.from(buffer), { checkCRC32: false });
  } catch (error) {
    throw new ImportError(`${label} is not a readable ZIP container.`, {
      status: 400,
      code: "bad_zip"
    });
  }

  const entries = Object.values(archive.files).filter(
    entry => !entry.dir && !entry.name.startsWith("__MACOSX/") && !entry.name.startsWith(".")
  );
  if (entries.length > limits.maxFiles * 8) {
    throw new ImportError(`${label} contains too many files.`, {
      status: 413,
      code: "too_many_entries"
    });
  }

  const files = new Map();
  let total = 0;
  for (const entry of entries) {
    const declared = Number(entry?._data?.uncompressedSize);
    if (Number.isFinite(declared) && declared > limits.maxDecompressedBytes) {
      throw new ImportError(`${label} expands beyond the import size limit.`, {
        status: 413,
        code: "zip_too_large"
      });
    }
    const data = await entry.async("uint8array");
    total += data.byteLength;
    if (total > limits.maxDecompressedBytes) {
      throw new ImportError(`${label} expands beyond the import size limit.`, {
        status: 413,
        code: "zip_too_large"
      });
    }
    files.set(entry.name.replace(/\\/g, "/"), data);
  }
  return files;
}

function resolveArchivePath(baseDirectory, href) {
  let clean = String(href ?? "").split("#")[0].replace(/\\/g, "/");
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // Keep the original path when a book uses a stray percent sign.
  }
  return path.posix.normalize(path.posix.join(baseDirectory || ".", clean)).replace(/^\.\//, "");
}

function directoryOf(name) {
  const directory = path.posix.dirname(name);
  return directory === "." ? "" : directory;
}

function textFromArchiveFile(name, bytes) {
  const decoded = decodeTextBuffer(bytes);
  if (/\.(?:html?|xhtml)$/i.test(name)) {
    return htmlToText(decoded, { wholeDocument: true });
  }
  return decoded;
}

async function parseEpub(file, limits) {
  const archive = await unzip(file.buffer, limits, file.name);
  const containerBytes = archive.get("META-INF/container.xml");
  let opfPath = "";
  if (containerBytes) {
    const container = decodeTextBuffer(containerBytes);
    const rootfile = /<rootfile\b[^>]*>/i.exec(container);
    if (rootfile) opfPath = attr(rootfile[0], "full-path");
  }
  if (!opfPath) {
    opfPath = [...archive.keys()].find(name => /\.opf$/i.test(name)) || "";
  }
  if (!opfPath || !archive.has(opfPath)) {
    throw new ImportError("This EPUB has no package document (OPF).", {
      status: 400,
      code: "bad_epub"
    });
  }

  const opf = decodeTextBuffer(archive.get(opfPath));
  const opfDirectory = directoryOf(opfPath);
  const manifest = new Map();
  for (const match of opf.matchAll(/<item\b[^>]*>/gi)) {
    const id = attr(match[0], "id");
    const href = attr(match[0], "href");
    if (!id || !href) continue;
    manifest.set(id, {
      href,
      path: resolveArchivePath(opfDirectory, href),
      mediaType: attr(match[0], "media-type").toLowerCase(),
      properties: attr(match[0], "properties").toLowerCase()
    });
  }

  const spine = [];
  for (const match of opf.matchAll(/<itemref\b[^>]*>/gi)) {
    if (attr(match[0], "linear").toLowerCase() === "no") continue;
    const idref = attr(match[0], "idref");
    const item = manifest.get(idref);
    if (item) spine.push(item);
  }
  if (!spine.length) {
    throw new ImportError("This EPUB has no readable spine items.", {
      status: 400,
      code: "empty_epub"
    });
  }

  const titleMap = new Map();
  for (const item of manifest.values()) {
    if (!item.properties.split(/\s+/).includes("nav")) continue;
    const bytes = archive.get(item.path);
    if (!bytes) continue;
    const nav = decodeTextBuffer(bytes);
    const navDirectory = directoryOf(item.path);
    for (const link of nav.matchAll(/<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi)) {
      const href = link[1] ?? link[2] ?? "";
      const target = resolveArchivePath(navDirectory, href);
      const label = decodeEntities(link[3].replace(/<[^>]*>/g, " "))
        .replace(/\s+/g, " ")
        .trim();
      if (target && label && !titleMap.has(target)) titleMap.set(target, label);
    }
  }
  for (const item of manifest.values()) {
    if (!/\.ncx$/i.test(item.path)) continue;
    const bytes = archive.get(item.path);
    if (!bytes) continue;
    const ncx = decodeTextBuffer(bytes);
    const ncxDirectory = directoryOf(item.path);
    for (const navPoint of ncx.matchAll(/<navPoint\b[^>]*>([\s\S]*?)<\/navPoint>/gi)) {
      const label = xmlText(navPoint[1], "text");
      const contentTag = /<content\b[^>]*>/i.exec(navPoint[1]);
      const src = contentTag ? attr(contentTag[0], "src") : "";
      const target = src ? resolveArchivePath(ncxDirectory, src) : "";
      if (target && label && !titleMap.has(target)) titleMap.set(target, label);
    }
  }

  const documents = [];
  let skippedShortItems = 0;
  for (const item of spine) {
    if (item.properties.split(/\s+/).includes("nav")) continue;
    const bytes = archive.get(item.path);
    if (!bytes) continue;
    if (!/\.(?:xhtml|html?|htm)$/i.test(item.path) && item.mediaType !== "application/xhtml+xml") {
      continue;
    }
    const text = textFromArchiveFile(item.path, bytes);
    if (!text.trim()) continue;
    if (countWords(text) < 8) {
      skippedShortItems += 1;
      continue;
    }
    documents.push({
      name: item.path,
      text,
      titleHint: titleMap.get(item.path) || "",
      forceSingleChapter: spine.length > 1,
      numberHint: null
    });
  }

  if (!documents.length) {
    throw new ImportError("This EPUB did not contain extractable chapter text.", {
      status: 400,
      code: "empty_epub"
    });
  }

  const warnings = [
    "EPUB text is imported, but original fonts, images and page styling are not."
  ];
  if (skippedShortItems) {
    warnings.push(
      `${skippedShortItems} very short spine item${skippedShortItems === 1 ? " was" : "s were"} skipped, usually cover or copyright pages.`
    );
  }

  return {
    format: "epub",
    documents,
    metadata: {
      title: xmlText(opf, "dc:title"),
      author: xmlTexts(opf, "dc:creator").join(", "),
      description: xmlText(opf, "dc:description")
    },
    warnings
  };
}

async function parseDocx(file, limits) {
  const archive = await unzip(file.buffer, limits, file.name);
  const documentBytes =
    archive.get("word/document.xml") ||
    [...archive.entries()].find(([name]) => /(?:^|\/)document\.xml$/i.test(name))?.[1];
  if (!documentBytes) {
    throw new ImportError("This DOCX has no word/document.xml file.", {
      status: 400,
      code: "bad_docx"
    });
  }

  const xml = decodeTextBuffer(documentBytes);
  const paragraphs = [];
  for (const match of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gi)) {
    const inner = match[1];
    const styleTag = /<w:pStyle\b[^>]*>/i.exec(inner);
    const style = styleTag ? attr(styleTag[0], "w:val") : "";
    let text = "";
    const textPattern = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/gi;
    for (const part of inner.matchAll(textPattern)) {
      if (part[1] !== undefined) text += decodeEntities(part[1]);
      else if (/^<w:tab/i.test(part[0])) text += "\t";
      else text += "\n";
    }
    text = text.replace(/\u00a0/g, " ").trimEnd();
    if (!text.trim()) continue;
    if (/^heading\s*[12]$/i.test(style)) {
      paragraphs.push(`# ${text.trim()}`);
    } else {
      paragraphs.push(text);
    }
  }

  if (!paragraphs.length) {
    throw new ImportError("This DOCX did not contain extractable text.", {
      status: 400,
      code: "empty_docx"
    });
  }

  const coreBytes = archive.get("docProps/core.xml");
  const core = coreBytes ? decodeTextBuffer(coreBytes) : "";
  return {
    format: "docx",
    documents: [
      {
        name: file.name,
        text: paragraphs.join("\n\n"),
        titleHint: "",
        forceSingleChapter: false,
        numberHint: null
      }
    ],
    metadata: {
      title: xmlText(core, "dc:title"),
      author: xmlText(core, "dc:creator"),
      description: xmlText(core, "dc:description")
    },
    warnings: [
      "DOCX text is imported. Images, comments, footnotes and complex tables are not."
    ]
  };
}

function linesFromPdfPage(items) {
  const positioned = items
    .filter(item => typeof item?.str === "string" && item.str.trim())
    .map(item => ({
      text: item.str,
      x: Number(item.transform?.[4] ?? 0),
      y: Number(item.transform?.[5] ?? 0),
      height: Math.abs(Number(item.height ?? item.transform?.[3] ?? 10)) || 10
    }))
    .sort((left, right) => right.y - left.y || left.x - right.x);

  const lines = [];
  for (const item of positioned) {
    const current = lines.at(-1);
    const tolerance = Math.max(1.5, Math.min(item.height, current?.height || item.height) * 0.35);
    if (current && Math.abs(current.y - item.y) <= tolerance) {
      current.items.push(item);
      current.height = Math.max(current.height, item.height);
    } else {
      lines.push({ y: item.y, height: item.height, items: [item] });
    }
  }

  return lines
    .map(line => ({
      y: line.y,
      height: line.height,
      text: line.items
        .sort((left, right) => left.x - right.x)
        .map(item => item.text)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
    }))
    .filter(line => line.text);
}

async function parsePdf(file, limits) {
  let pdf;
  try {
    pdf = await getDocument({
      data: new Uint8Array(file.buffer),
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
      useWorkerFetch: false,
      verbosity: 0
    }).promise;
  } catch (error) {
    if (String(error?.name || "").includes("Password")) {
      throw new ImportError(
        "This PDF is password-protected. Import an unlocked export instead; passwords and DRM are not bypassed.",
        { status: 400, code: "password_pdf" }
      );
    }
    throw new ImportError("This PDF could not be read.", {
      status: 400,
      code: "bad_pdf"
    });
  }

  try {
    const metadata = await pdf.getMetadata().catch(() => null);
    const pages = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const lines = linesFromPdfPage(content.items);
      if (!lines.length) continue;
      let pageText = "";
      let previous = null;
      for (const line of lines) {
        if (previous) {
          const gap = previous.y - line.y;
          const threshold = Math.max(previous.height, line.height) * 1.55;
          pageText += gap > threshold ? "\n\n" : "\n";
        }
        pageText += line.text;
        previous = line;
      }
      pages.push(pageText);
    }

    const text = pages.join("\n\n").trim();
    if (countWords(text) < 5) {
      throw new ImportError(
        "This PDF has no extractable text. It may be a scanned image and would need OCR before importing.",
        { status: 400, code: "scanned_pdf" }
      );
    }

    const info = metadata?.info || {};
    return {
      format: "pdf",
      documents: [
        {
          name: file.name,
          text,
          titleHint: "",
          forceSingleChapter: false,
          numberHint: null
        }
      ],
      metadata: {
        title: typeof info.Title === "string" ? info.Title.trim() : "",
        author:
          typeof info.Author === "string"
            ? info.Author.trim()
            : typeof info.Creator === "string"
              ? info.Creator.trim()
              : "",
        description: ""
      },
      warnings: [
        "PDF text is imported as reading text. Columns, page headers and exact line breaks are normalised."
      ]
    };
  } finally {
    await pdf.destroy().catch(() => {});
  }
}

async function parseZip(file, limits) {
  const archive = await unzip(file.buffer, limits, file.name);
  const names = [...archive.keys()]
    .filter(name => ZIP_TEXT_EXTENSIONS.has(fileExtension(name)))
    .filter(name => !/(?:^|\/)(?:__MACOSX|\.DS_Store|Thumbs\.db)/i.test(name))
    .sort(naturalCompare);
  if (!names.length) {
    throw new ImportError(
      "This ZIP has no .txt, .md, .html or .xhtml chapter files.",
      { status: 400, code: "empty_zip" }
    );
  }
  if (names.length > limits.maxFiles) {
    throw new ImportError(
      `This ZIP contains ${names.length} chapter files. The limit is ${limits.maxFiles}.`,
      { status: 413, code: "too_many_files" }
    );
  }

  const forceSingleChapter = names.length > 1;
  const documents = names.map(name => ({
    name,
    text: textFromArchiveFile(name, archive.get(name)),
    titleHint: "",
    forceSingleChapter,
    numberHint: numberFromFilename(name)
  }));
  const topFolders = new Set(
    names.map(name => name.includes("/") ? name.split("/")[0] : "").filter(Boolean)
  );
  const title = topFolders.size === 1 ? [...topFolders][0].replace(/[_-]+/g, " ") : "";
  return {
    format: "zip",
    documents,
    metadata: { title, author: "", description: "" },
    warnings: [
      "ZIP chapter files are ordered by filename, then their detected chapter heading."
    ]
  };
}

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const source = String(text ?? "").replace(/\r\n?/g, "\n");
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
      continue;
    }
    if (character === '"') {
      quoted = true;
    } else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += character;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function parseCsvExport(text) {
  const rows = parseCsvRows(text);
  if (rows.length < 2) {
    throw new ImportError("This CSV export has no chapter rows.", {
      status: 400,
      code: "empty_export"
    });
  }
  const header = rows[0].map(value => value.trim().toLowerCase().replace(/\s+/g, "_"));
  const find = candidates => header.findIndex(value => candidates.includes(value));
  const contentIndex = find([
    "content",
    "text",
    "body",
    "chapter_text",
    "chapter_content",
    "markdown"
  ]);
  const titleIndex = find(["chapter_title", "title", "name", "chapter"]);
  const numberIndex = find(["chapter_number", "number", "chapter_no", "chapter_index", "index"]);
  const bookTitleIndex = find(["book_title", "novel_title", "book"]);
  const authorIndex = find(["author", "book_author", "creator"]);
  if (contentIndex < 0) {
    throw new ImportError(
      "CSV exports need a content, text, body, chapter_text or markdown column.",
      { status: 400, code: "bad_export" }
    );
  }

  const documents = [];
  let title = "";
  let author = "";
  for (let index = 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row.some(value => value.trim())) continue;
    const content = row[contentIndex] ?? "";
    if (!content.trim()) continue;
    const rowTitle = titleIndex >= 0 ? (row[titleIndex] ?? "").trim() : "";
    const numberText = numberIndex >= 0 ? (row[numberIndex] ?? "").trim() : "";
    const number = /^\d{1,4}$/.test(numberText)
      ? Number(numberText)
      : parseNumberToken(numberText);
    if (!title && bookTitleIndex >= 0) title = (row[bookTitleIndex] ?? "").trim();
    if (!author && authorIndex >= 0) author = (row[authorIndex] ?? "").trim();
    documents.push({
      name: rowTitle || `Chapter ${documents.length + 1}`,
      text: content,
      titleHint: rowTitle,
      forceSingleChapter: true,
      numberHint: Number.isInteger(number) ? number : null
    });
  }

  if (!documents.length) {
    throw new ImportError("This CSV export has no rows with chapter text.", {
      status: 400,
      code: "empty_export"
    });
  }
  return {
    format: "csv-export",
    documents,
    metadata: { title, author, description: "" },
    warnings: ["Reading-app CSV exports are imported as supplied; no app account is connected."]
  };
}

function chapterValue(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.join("\n");
  return "";
}

export function parseJsonExport(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ImportError("This JSON export is not valid JSON.", {
      status: 400,
      code: "bad_export"
    });
  }

  const book = data && !Array.isArray(data) && data.book && typeof data.book === "object"
    ? data.book
    : data && !Array.isArray(data) && data.novel && typeof data.novel === "object"
      ? data.novel
      : data && !Array.isArray(data)
        ? data
        : {};
  const chapterList = Array.isArray(data)
    ? data
    : Array.isArray(data?.chapters)
      ? data.chapters
      : Array.isArray(data?.chapterList)
        ? data.chapterList
        : Array.isArray(book?.chapters)
          ? book.chapters
          : [];

  if (!chapterList.length) {
    throw new ImportError(
      "JSON exports need a chapters array, or an array of chapter objects.",
      { status: 400, code: "bad_export" }
    );
  }

  const documents = [];
  for (const [index, chapter] of chapterList.entries()) {
    if (!chapter || typeof chapter !== "object") continue;
    const content =
      chapterValue(chapter.content) ||
      chapterValue(chapter.text) ||
      chapterValue(chapter.body) ||
      chapterValue(chapter.markdown) ||
      chapterValue(chapter.chapterText);
    if (!content.trim()) continue;
    const title = String(
      chapter.title || chapter.name || chapter.chapterTitle || chapter.chapter_title || ""
    ).trim();
    const rawNumber =
      chapter.number ?? chapter.chapterNumber ?? chapter.chapter_number ?? chapter.index ?? null;
    const number =
      typeof rawNumber === "number" && Number.isInteger(rawNumber)
        ? rawNumber
        : parseNumberToken(rawNumber);
    documents.push({
      name: title || `Chapter ${index + 1}`,
      text: content,
      titleHint: title,
      forceSingleChapter: true,
      numberHint: Number.isInteger(number) ? number : null
    });
  }

  if (!documents.length) {
    throw new ImportError("This JSON export has no chapters with text.", {
      status: 400,
      code: "empty_export"
    });
  }

  return {
    format: "json-export",
    documents,
    metadata: {
      title: String(book.title || data?.title || "").trim(),
      author: String(book.author || data?.author || data?.creator || "").trim(),
      description: String(book.description || data?.description || "").trim()
    },
    warnings: ["Reading-app JSON exports are imported as supplied; no app account is connected."]
  };
}

function commonBookTitle(files) {
  const names = files
    .map(file => titleFromFilename(file.name))
    .filter(Boolean);
  if (names.length < 2) return "";
  let prefix = names[0];
  for (const name of names.slice(1)) {
    let index = 0;
    while (
      index < prefix.length &&
      index < name.length &&
      prefix[index].toLowerCase() === name[index].toLowerCase()
    ) {
      index += 1;
    }
    prefix = prefix.slice(0, index);
  }
  return prefix
    .replace(/[\s–—:._-]+$/g, "")
    .replace(/\s+(?:chapter|part|book|volume|episode)\s*$/i, "")
    .trim();
}

function parseTextFile(file, forceSingleChapter) {
  const decoded = decodeTextBuffer(file.buffer);
  const { metadata, text } = metadataFromText(decoded);
  return {
    format: "text",
    documents: [
      {
        name: file.name,
        text,
        titleHint: "",
        forceSingleChapter,
        numberHint: forceSingleChapter ? numberFromFilename(file.name) : null
      }
    ],
    metadata: {
      title: metadata.title,
      author: metadata.author,
      description: ""
    },
    warnings: []
  };
}

function mergeResults(results) {
  const documents = [];
  let title = "";
  let author = "";
  let description = "";
  const warnings = [];
  const formats = new Set();
  for (const result of results) {
    for (const document of result.documents) documents.push(document);
    title ||= result.metadata?.title || "";
    author ||= result.metadata?.author || "";
    description ||= result.metadata?.description || "";
    warnings.push(...(result.warnings || []));
    formats.add(result.format);
  }
  return {
    format: [...formats].join("+") || "files",
    documents,
    metadata: { title, author, description },
    warnings: [...new Set(warnings)]
  };
}

export async function parseUploadedFiles(files, { mode = "files", limits = {} } = {}) {
  const effectiveLimits = { ...DEFAULT_LIMITS, ...limits };
  if (!Array.isArray(files) || !files.length) {
    throw new ImportError("Choose at least one file to import.", {
      status: 400,
      code: "no_files"
    });
  }
  if (files.length > effectiveLimits.maxFiles) {
    throw new ImportError(
      `You selected ${files.length} files. The limit is ${effectiveLimits.maxFiles}.`,
      { status: 413, code: "too_many_files" }
    );
  }

  const totalBytes = files.reduce((sum, file) => sum + Buffer.byteLength(file.buffer), 0);
  if (totalBytes > effectiveLimits.maxBytes) {
    throw new ImportError("The selected files are larger than the import limit.", {
      status: 413,
      code: "too_large"
    });
  }

  const kinds = files.map(file => ({ file, kind: detectFileKind(file) }));

  if (mode === "export") {
    const unsupported = kinds.find(entry => !["json", "csv"].includes(entry.kind));
    if (unsupported) {
      throw new ImportError(
        "Reading-app exports must be JSON or CSV. Use file upload for books and chapters.",
        { status: 400, code: "bad_export" }
      );
    }
    const results = [];
    for (const { file, kind } of kinds) {
      const text = decodeTextBuffer(file.buffer);
      results.push(kind === "csv" ? parseCsvExport(text) : parseJsonExport(text));
    }
    return mergeResults(results);
  }

  const unsupported = kinds.find(entry => entry.kind === "unsupported" || ["json", "csv"].includes(entry.kind));
  if (unsupported) {
    throw new ImportError(
      `“${unsupported.file.name}” is not a supported book or chapter file. Use EPUB, PDF, DOCX, TXT, Markdown, ZIP or a reading-app export.`,
      { status: 400, code: "unsupported_file" }
    );
  }
  if (kinds.filter(entry => entry.kind === "epub").length > 1) {
    throw new ImportError(
      "Upload one EPUB at a time. Multiple chapter files can be TXT, Markdown, DOCX, PDF or a ZIP.",
      { status: 400, code: "multiple_epub" }
    );
  }

  const batch = files.length > 1;
  const results = [];
  for (const { file, kind } of kinds) {
    if (kind === "text") {
      results.push(parseTextFile(file, batch));
    } else if (kind === "epub") {
      results.push(await parseEpub(file, effectiveLimits));
    } else if (kind === "docx") {
      const result = await parseDocx(file, effectiveLimits);
      if (batch) {
        result.documents.forEach(document => {
          document.forceSingleChapter = true;
          document.numberHint = numberFromFilename(file.name);
        });
      }
      results.push(result);
    } else if (kind === "pdf") {
      const result = await parsePdf(file, effectiveLimits);
      if (batch) {
        result.documents.forEach(document => {
          document.forceSingleChapter = true;
          document.numberHint = numberFromFilename(file.name);
        });
      }
      results.push(result);
    } else if (kind === "zip") {
      results.push(await parseZip(file, effectiveLimits));
    }
  }

  const merged = mergeResults(results);
  if (batch && ["text", "docx", "pdf"].includes(merged.format)) {
    const inferred = commonBookTitle(files);
    if (inferred && !merged.metadata.title) merged.metadata.title = inferred;
    merged.warnings.push(
      "Multiple chapter files are ordered by filename and detected chapter numbers."
    );
  }
  return merged;
}
