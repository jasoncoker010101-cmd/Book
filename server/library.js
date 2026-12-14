import fs from "node:fs/promises";
import path from "node:path";
import { parseMarkdown, countWords } from "../shared/markdown.js";
import { buildIndex, searchIndex as searchOn } from "./retrieval.js";

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const REFERENCE_DIRECTORIES = ["lore", "worldbuilding", "notes", "reference"];
const REFERENCE_EXTENSIONS = new Set([".md", ".markdown", ".txt"]);
const MAX_REFERENCE_FILES = 200;

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function resolveInside(root, relativePath, label) {
  if (typeof relativePath !== "string" || !relativePath.trim()) {
    throw new Error(`${label} has no file path.`);
  }
  const value = relativePath.replaceAll("\\", "/");
  if (value.startsWith("/") || value.includes("\0") || value.split("/").includes("..")) {
    throw new Error(`${label} path escapes the content root.`);
  }
  const resolved = path.resolve(root, value);
  if (!isInside(root, resolved)) {
    throw new Error(`${label} path escapes the content root.`);
  }
  return resolved;
}

function posixRelative(root, absolute) {
  return path.relative(root, absolute).split(path.sep).join("/");
}

function asString(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

async function readJSON(filePath, label) {
  let raw;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch {
    throw new Error(`${label} could not be read.`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${label} is not valid JSON.`);
  }
}

async function walkReferenceFiles(directory) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === "ENOENT") return [];
    throw error;
  }

  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await walkReferenceFiles(absolute));
    } else if (entry.isFile()) {
      const extension = path.extname(entry.name).toLowerCase();
      if (REFERENCE_EXTENSIONS.has(extension)) files.push(absolute);
    }
    if (files.length > MAX_REFERENCE_FILES) {
      throw new Error("Too many reference files; reduce the reference folders.");
    }
  }
  return files;
}

function extractKnownNames(docs) {
  const counts = new Map();
  const ignored = new Set([
    "The", "A", "An", "And", "But", "Then", "He", "She", "They", "It",
    "His", "Her", "Their", "Its", "Chapter", "When", "Where", "What", "Who",
    "Why", "How", "There", "This", "That", "Nobody", "Someone", "Something",
    "One", "Two", "I", "God", "Captain", "Boy"
  ]);

  for (const doc of docs) {
    if (doc.sourceType !== "chapter") continue;
    const matches = doc.text.match(/\b[A-Z][a-z]{2,}\b/g) || [];
    for (const match of matches) {
      if (ignored.has(match)) continue;
      counts.set(match, (counts.get(match) || 0) + 1);
    }
  }

  return [...counts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 40)
    .map(([name]) => name);
}

function chapterPassageId(slug, chapterNumber, paragraphIndex) {
  return `${slug}:ch:${chapterNumber}:${paragraphIndex}`;
}

function referencePassageId(slug, referenceIndex, paragraphIndex) {
  return `${slug}:ref:${referenceIndex}:${paragraphIndex}`;
}

async function loadNovel(root, entry) {
  const slug = asString(entry?.slug);
  if (!SLUG_PATTERN.test(slug)) {
    throw new Error("A novel in novels/index.json has an invalid slug.");
  }

  const bookPath = resolveInside(root, entry.path, `Book "${slug}"`);
  const book = await readJSON(bookPath, `Book "${slug}"`);
  const bookDirectory = path.dirname(bookPath);
  const title = asString(book.title, slug);
  const description = asString(book.description);
  const genre = asString(book.genre);
  const novelRelativeDirectory = posixRelative(root, bookDirectory);

  const rawChapters = Array.isArray(book.chapters) ? book.chapters : [];
  if (!rawChapters.length) {
    throw new Error(`Book "${slug}" has no chapters.`);
  }

  const usedNumbers = new Set();
  const chapters = [];
  const chapterDocs = [];
  let seq = 0;

  for (const [index, item] of rawChapters.entries()) {
    const number = Number.isInteger(item?.number) ? item.number : index + 1;
    if (usedNumbers.has(number)) {
      throw new Error(`Book "${slug}" repeats chapter number ${number}.`);
    }
    usedNumbers.add(number);

    const chapterPath = resolveInside(bookDirectory, item?.file, `A chapter in "${slug}"`);
    let source;
    try {
      source = await fs.readFile(chapterPath, "utf8");
    } catch {
      throw new Error(`A chapter file in "${slug}" could not be read.`);
    }

    const parsed = parseMarkdown(source);
    const chapterTitle = parsed.title || asString(item?.title, `Chapter ${number}`);
    const file = posixRelative(bookDirectory, chapterPath);

    chapters.push({
      number,
      title: chapterTitle,
      configuredTitle: asString(item?.title),
      file: `${novelRelativeDirectory}/${file}`,
      paragraphCount: parsed.paragraphCount,
      wordCount: parsed.wordCount || countWords(source)
    });

    for (const block of parsed.blocks) {
      if (block.type !== "paragraph") continue;
      chapterDocs.push({
        id: chapterPassageId(slug, number, block.paragraphIndex),
        novelSlug: slug,
        novelTitle: title,
        sourceType: "chapter",
        chapterNumber: number,
        chapterTitle,
        chapterIndex: index,
        paragraphIndex: block.paragraphIndex,
        seq,
        path: `${novelRelativeDirectory}/${file}`,
        documentTitle: chapterTitle,
        text: block.text
      });
      seq += 1;
    }
  }

  const referencePaths = new Set();
  for (const directoryName of REFERENCE_DIRECTORIES) {
    const files = await walkReferenceFiles(path.join(bookDirectory, directoryName));
    for (const file of files) referencePaths.add(file);
  }
  if (Array.isArray(book.references)) {
    for (const reference of book.references) {
      referencePaths.add(resolveInside(bookDirectory, reference, `A reference in "${slug}"`));
    }
  }

  const referenceDocs = [];
  const referenceFiles = [...referencePaths].sort();
  for (const [referenceIndex, file] of referenceFiles.entries()) {
    let source;
    try {
      source = await fs.readFile(file, "utf8");
    } catch {
      throw new Error(`A reference file in "${slug}" could not be read.`);
    }
    const parsed = parseMarkdown(source);
    const relativeFile = posixRelative(bookDirectory, file);
    const documentTitle = parsed.title || path.basename(file, path.extname(file));
    for (const block of parsed.blocks) {
      if (block.type !== "paragraph") continue;
      referenceDocs.push({
        id: referencePassageId(slug, referenceIndex, block.paragraphIndex),
        novelSlug: slug,
        novelTitle: title,
        sourceType: "reference",
        chapterNumber: null,
        chapterTitle: null,
        chapterIndex: null,
        paragraphIndex: block.paragraphIndex,
        seq: null,
        path: `${novelRelativeDirectory}/${relativeFile}`,
        documentTitle,
        text: block.text
      });
    }
  }

  const docs = [...chapterDocs, ...referenceDocs];
  const knownNames = extractKnownNames(docs);
  const referenceTitles = [...new Set(referenceDocs.map(doc => doc.documentTitle))];

  return {
    slug,
    title,
    description,
    genre,
    chapters,
    passages: docs,
    references: referenceFiles.map((file, index) => ({
      index,
      title: [...new Set(
        referenceDocs
          .filter(doc => doc.id.startsWith(`${slug}:ref:${index}:`))
          .map(doc => doc.documentTitle)
      )][0] || path.basename(file),
      path: `${novelRelativeDirectory}/${posixRelative(bookDirectory, file)}`
    })),
    knownNames,
    referenceTitles,
    index: buildIndex(docs),
    passageById: new Map(docs.map(doc => [doc.id, doc])),
    words: chapters.reduce((total, chapter) => total + chapter.wordCount, 0)
  };
}

export async function loadLibrary(rootDirectory) {
  const index = await readJSON(
    path.join(rootDirectory, "novels", "index.json"),
    "novels/index.json"
  );
  if (!Array.isArray(index.novels)) {
    throw new Error("novels/index.json must contain a novels array.");
  }

  const novels = [];
  const seenSlugs = new Set();

  for (const entry of index.novels) {
    if (seenSlugs.has(entry?.slug)) {
      throw new Error("novels/index.json repeats a novel slug.");
    }
    const novel = await loadNovel(rootDirectory, entry);
    seenSlugs.add(novel.slug);
    novels.push(novel);
  }

  const passages = novels.flatMap(novel => novel.passages);
  const allPassageById = new Map(passages.map(doc => [doc.id, doc]));

  return {
    novels,
    novelBySlug: new Map(novels.map(novel => [novel.slug, novel])),
    allPassageById,
    allIndex: buildIndex(passages),
    stats: {
      novels: novels.length,
      chapters: novels.reduce((total, novel) => total + novel.chapters.length, 0),
      passages: passages.length,
      references: novels.reduce((total, novel) => total + novel.references.length, 0)
    }
  };
}

export function availableChapterLabels(novel) {
  return novel.chapters.map(
    chapter => `Chapter ${chapter.number}: ${chapter.title}`
  );
}

export function firstUserQuestion(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === "user") return messages[index].content;
  }
  return "";
}

export function retrieveForNovel(library, novelSlug, queries, options) {
  const novel = novelSlug ? library.novelBySlug.get(novelSlug) : null;
  if (novelSlug && !novel) return { novel: null, results: [], byId: new Map() };

  if (novel) {
    return {
      novel,
      results: searchOn(novel.index, queries, options),
      byId: novel.passageById
    };
  }

  return {
    novel: null,
    results: searchOn(library.allIndex, queries, options),
    byId: library.allPassageById
  };
}
