import { createHash } from "node:crypto";

import { collapseWhitespace, countWords } from "../../shared/markdown.js";

const NUMBER_WORDS = new Map([
  ["zero", 0],
  ["one", 1],
  ["two", 2],
  ["three", 3],
  ["four", 4],
  ["five", 5],
  ["six", 6],
  ["seven", 7],
  ["eight", 8],
  ["nine", 9],
  ["ten", 10],
  ["eleven", 11],
  ["twelve", 12],
  ["thirteen", 13],
  ["fourteen", 14],
  ["fifteen", 15],
  ["sixteen", 16],
  ["seventeen", 17],
  ["eighteen", 18],
  ["nineteen", 19],
  ["twenty", 20],
  ["thirty", 30],
  ["forty", 40],
  ["fifty", 50],
  ["sixty", 60],
  ["seventy", 70],
  ["eighty", 80],
  ["ninety", 90]
]);

const SPECIAL_HEADINGS =
  /^(prologue|epilogue|interlude|afterword|foreword|preface|introduction|appendix|bonus chapter|bonus|author'?s note)(?:\s*[:.\-–—]\s*(.*))?$/i;
const CHAPTER_HEADING =
  /^(chapter|chap\.?|ch\.?)\s+([0-9]{1,4}|[a-z]+(?:-[a-z]+)*|[ivxlcdm]+)(?=\s|[:.\-–—]|$)(?:\s*[:.\-–—]\s*|\s+)?(.*)$/i;
const GROUP_HEADING =
  /^(part|book|volume|episode)\s+([0-9]{1,4}|[a-z]+(?:-[a-z]+)*|[ivxlcdm]+)(?=\s|[:.\-–—]|$)(?:\s*[:.\-–—]\s*|\s+)?(.*)$/i;
const DECIMAL_HEADING = /^([0-9]{1,4})\s*[.)]\s+(.+)$/;
const DASH_HEADING = /^([0-9]{1,4})\s*[–—-]\s*(.+)$/;
const BARE_NUMBER = /^([0-9]{1,4})$/;
const MARKDOWN_HEADING = /^(#{1,6})\s+(.+?)\s*#*$/;
const FRONT_MATTER_NOISE =
  /^(?:copyright|all rights reserved|isbn|published by|dedication|also by|table of contents|contents)\b/i;

const naturalCollator = new Intl.Collator("en", {
  numeric: true,
  sensitivity: "base"
});

export class ImportError extends Error {
  constructor(message, { status = 400, code = "import_error" } = {}) {
    super(message);
    this.name = "ImportError";
    this.status = status;
    this.code = code;
  }
}

export function normalizeNewlines(value) {
  return String(value ?? "").replace(/\r\n?/g, "\n");
}

export function naturalCompare(left, right) {
  return naturalCollator.compare(String(left ?? ""), String(right ?? ""));
}

function romanToNumber(value) {
  const roman = String(value ?? "").toUpperCase();
  if (!/^[IVXLCDM]+$/.test(roman)) return null;
  const values = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  let previous = 0;
  for (let index = roman.length - 1; index >= 0; index -= 1) {
    const current = values[roman[index]];
    if (!current) return null;
    total += current < previous ? -current : current;
    previous = Math.max(previous, current);
  }
  return total > 0 && total < 4000 ? total : null;
}

function wordsToNumber(value) {
  const parts = String(value ?? "").toLowerCase().split("-");
  if (parts.some(part => !NUMBER_WORDS.has(part))) return null;
  const total = parts.reduce((sum, part) => sum + NUMBER_WORDS.get(part), 0);
  return Number.isInteger(total) && total >= 0 ? total : null;
}

export function parseNumberToken(value) {
  const token = String(value ?? "").trim();
  if (/^\d{1,4}$/.test(token)) return Number(token);
  const roman = romanToNumber(token);
  if (roman !== null) return roman;
  return wordsToNumber(token);
}

function cleanHeadingTitle(value) {
  return collapseWhitespace(String(value ?? "").replace(/^[\s:–—.-]+/, ""));
}

function acceptsHeadingLine(line, rest) {
  if (line.length > 160) return false;
  if (!rest) return true;
  const words = rest.split(/\s+/).filter(Boolean);
  if (words.length > 16) return false;
  if (/[.!?]$/.test(rest) && words.length > 5) return false;
  return true;
}

/**
 * Return a chapter heading when a line looks like a real boundary. Markdown
 * headings are accepted for level one and two only; deeper headings are kept
 * as prose so a scene subheading is not mistaken for a new chapter.
 */
export function parseChapterHeading(line, { allowGroup = false, allowGeneric = false } = {}) {
  const trimmed = String(line ?? "").trim();
  if (!trimmed || trimmed.length > 200) return null;

  const markdown = MARKDOWN_HEADING.exec(trimmed);
  const content = markdown ? markdown[2].trim() : trimmed;
  const level = markdown ? markdown[1].length : null;

  if (markdown && level > 2) return null;

  const special = SPECIAL_HEADINGS.exec(content);
  if (special) {
    return {
      title: content,
      number: null,
      kind: "special",
      sourceHeading: content,
      level
    };
  }

  const chapter = CHAPTER_HEADING.exec(content);
  if (chapter) {
    const number = parseNumberToken(chapter[2]);
    if (number !== null) {
      const rest = cleanHeadingTitle(chapter[3]);
      if (!acceptsHeadingLine(content, rest)) return null;
      return {
        title: rest || content,
        number,
        kind: "chapter",
        sourceHeading: content,
        level
      };
    }
  }

  if (allowGroup) {
    const group = GROUP_HEADING.exec(content);
    if (group) {
      const number = parseNumberToken(group[2]);
      if (number !== null) {
        const rest = cleanHeadingTitle(group[3]);
        if (!acceptsHeadingLine(content, rest)) return null;
        return {
          title: rest || content,
          number,
          kind: "group",
          sourceHeading: content,
          level
        };
      }
    }
  }

  const decimal = DECIMAL_HEADING.exec(content);
  if (decimal) {
    const rest = cleanHeadingTitle(decimal[2]);
    if (!acceptsHeadingLine(content, rest)) return null;
    return {
      title: rest || `Chapter ${decimal[1]}`,
      number: Number(decimal[1]),
      kind: "number",
      sourceHeading: content,
      level
    };
  }

  const dashed = DASH_HEADING.exec(content);
  if (dashed) {
    const rest = cleanHeadingTitle(dashed[2]);
    if (!acceptsHeadingLine(content, rest)) return null;
    return {
      title: rest || `Chapter ${dashed[1]}`,
      number: Number(dashed[1]),
      kind: "number",
      sourceHeading: content,
      level
    };
  }

  const bare = BARE_NUMBER.exec(content);
  if (bare && markdown) {
    return {
      title: `Chapter ${bare[1]}`,
      number: Number(bare[1]),
      kind: "number",
      sourceHeading: content,
      level
    };
  }

  if (markdown && allowGeneric) {
    return {
      title: content,
      number: null,
      kind: "heading",
      sourceHeading: content,
      level
    };
  }

  return null;
}

function firstChapterHeading(lines, options) {
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].trim()) continue;
    const parsed = parseChapterHeading(lines[index], options);
    return parsed ? { index, heading: parsed } : null;
  }
  return null;
}

function findHeadings(lines, allowGroup) {
  const headings = [];
  for (let index = 0; index < lines.length; index += 1) {
    const parsed = parseChapterHeading(lines[index], {
      allowGroup,
      allowGeneric: Boolean(MARKDOWN_HEADING.exec(lines[index].trim()))
    });
    if (parsed) headings.push({ index, heading: parsed });
  }
  return headings;
}

function looksLikeSubstantiveOpening(text) {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const words = countWords(trimmed);
  if (words >= 80) return true;
  const lines = trimmed.split("\n").map(line => line.trim()).filter(Boolean);
  if (!lines.length) return false;
  if (lines.every(line => FRONT_MATTER_NOISE.test(line))) return false;
  if (words < 20 && lines.length <= 3) return false;
  return words >= 40;
}

function makeChapter({
  title,
  body,
  detectedNumber = null,
  sourceName = "",
  unidentified = false,
  headingFound = false
}) {
  return {
    title: collapseWhitespace(title) || "Untitled chapter",
    body: normalizeNewlines(body).replace(/^\n+|\n+$/g, ""),
    detectedNumber: Number.isInteger(detectedNumber) ? detectedNumber : null,
    sourceName,
    unidentified,
    headingFound
  };
}

/**
 * Split one text document into chapter-shaped pieces. The prose between
 * heading lines is kept verbatim apart from normalised line endings and
 * leading/trailing blank lines.
 */
export function splitTextIntoChapters(
  text,
  {
    sourceName = "",
    titleFallback = "",
    titleHint = "",
    numberHint = null,
    forceSingleChapter = false
  } = {}
) {
  const normalized = normalizeNewlines(text);
  const lines = normalized.split("\n");

  if (forceSingleChapter) {
    const found = firstChapterHeading(lines, {
      allowGroup: false,
      allowGeneric: true
    });
    if (found) {
      const body = lines.slice(found.index + 1).join("\n");
      return [
        makeChapter({
          title: titleHint || found.heading.title || titleFallback || titleFromFilename(sourceName),
          body: body || "",
          detectedNumber:
            Number.isInteger(numberHint) ? numberHint : found.heading.number,
          sourceName,
          unidentified: false,
          headingFound: true
        })
      ];
    }

    return [
      makeChapter({
        title: titleHint || titleFromFilename(sourceName) || titleFallback,
        body: normalized,
        detectedNumber: numberHint,
        sourceName,
        unidentified: false,
        headingFound: false
      })
    ];
  }

  let headings = findHeadings(lines, false);
  if (!headings.length) headings = findHeadings(lines, true);

  if (!headings.length) {
    if (!normalized.trim()) return [];
    return [
      makeChapter({
        title: titleHint || titleFallback || titleFromFilename(sourceName),
        body: normalized,
        detectedNumber: numberHint,
        sourceName,
        unidentified: true,
        headingFound: false
      })
    ];
  }

  const chapters = [];
  const opening = lines.slice(0, headings[0].index).join("\n");
  if (looksLikeSubstantiveOpening(opening)) {
    chapters.push(
      makeChapter({
        title: "Opening section",
        body: opening,
        detectedNumber: null,
        sourceName,
        unidentified: true,
        headingFound: false
      })
    );
  }

  headings.forEach((entry, headingIndex) => {
    const next = headings[headingIndex + 1];
    const body = lines
      .slice(entry.index + 1, next ? next.index : lines.length)
      .join("\n");
    chapters.push(
      makeChapter({
        title: entry.heading.title,
        body,
        detectedNumber:
          entry.heading.number !== null ? entry.heading.number : null,
        sourceName,
        unidentified: false,
        headingFound: true
      })
    );
  });

  return chapters;
}

export function titleFromFilename(value) {
  const raw = String(value ?? "").split(/[\\/]/).filter(Boolean).at(-1) || "";
  const base = raw.replace(/\.[a-z0-9]{1,8}$/i, "");
  const withoutNumber = base
    .replace(
      /^[\s._-]*(?:chapter|chap|ch|part|book|episode)?[\s._-]*\d{1,4}[\s._-]*(?:[–—-]\s*)?/i,
      ""
    )
    .replace(/^(?:chapter|chap|ch|part|book|episode)[\s._-]+/i, "")
    .trim();
  const title = (withoutNumber || base)
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s–—:.-]+|[\s–—:.-]+$/g, "")
    .trim();
  return title || "Untitled chapter";
}

export function numberFromFilename(value) {
  const raw = String(value ?? "").split(/[\\/]/).filter(Boolean).at(-1) || "";
  const base = raw.replace(/\.[a-z0-9]{1,8}$/i, "");
  const leading = /^(?:chapter|chap|ch|part|book|episode)?[\s._-]*(\d{1,4})(?:\D|$)/i.exec(
    base
  );
  if (leading) return Number(leading[1]);
  const separated = /(?:^|[\s._-])(\d{1,4})[\s._-]+(?:chapter|chap|ch|part|book|episode)?/i.exec(
    base
  );
  return separated ? Number(separated[1]) : null;
}

export function fingerprintText(text) {
  const normalized = normalizeNewlines(text)
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!normalized) return "";
  return createHash("sha256").update(normalized).digest("hex");
}

function missingChapterReport(numbers) {
  const unique = [...new Set(numbers.filter(number => Number.isInteger(number) && number > 0))]
    .sort((left, right) => left - right);
  if (unique.length < 2) {
    return { missingChapters: [], missingRanges: [] };
  }

  const missingChapters = [];
  const missingRanges = [];
  for (let index = 1; index < unique.length; index += 1) {
    const before = unique[index - 1];
    const after = unique[index];
    if (after - before <= 1) continue;
    const start = before + 1;
    const end = after - 1;
    missingRanges.push(start === end ? String(start) : `${start}–${end}`);
    if (missingChapters.length < 100) {
      for (let number = start; number <= end && missingChapters.length < 100; number += 1) {
        missingChapters.push(number);
      }
    }
  }
  return { missingChapters, missingRanges };
}

function isPrologueLike(title) {
  return /^(?:prologue|foreword|preface|introduction)\b/i.test(String(title ?? ""));
}

function nextFreeNumber(used, start = 1) {
  let candidate = Math.max(0, Math.trunc(start));
  while (used.has(candidate)) candidate += 1;
  return candidate;
}

/**
 * Give every chapter a unique integer, sort by that number, and compare text
 * fingerprints against other imported chapters and existing chapters.
 */
export function prepareChapters(
  items,
  { existingNumbers = [], existingFingerprints = new Map(), maxChapters = 2000 } = {}
) {
  if (!Array.isArray(items)) return { chapters: [], summary: {} };
  if (items.length > maxChapters) {
    throw new ImportError(
      `This import contains ${items.length} chapters. The limit is ${maxChapters}.`,
      { status: 413, code: "too_many_chapters" }
    );
  }

  const used = new Set(
    existingNumbers.filter(number => Number.isInteger(number) && number >= 0)
  );
  const prepared = [];
  let lastAssigned = null;

  items.forEach((item, index) => {
    const detected = Number.isInteger(item.detectedNumber) ? item.detectedNumber : null;
    let number = null;
    let numberAdjusted = false;

    if (detected !== null && detected >= 0 && !used.has(detected)) {
      number = detected;
    } else if (detected !== null) {
      const after = Math.max(...used, detected);
      number = nextFreeNumber(used, after + 1);
      numberAdjusted = true;
    } else if (isPrologueLike(item.title) && !used.has(0)) {
      number = 0;
    } else {
      const start = lastAssigned === null ? 1 : Math.max(1, lastAssigned + 1);
      number = nextFreeNumber(used, start);
    }

    used.add(number);
    lastAssigned = number;

    prepared.push({
      ...item,
      id: `chapter-${index + 1}`,
      number,
      numberAdjusted,
      order: index
    });
  });

  prepared.sort((left, right) => left.number - right.number || left.order - right.order);

  const importedFingerprints = new Map();
  const chapters = prepared.map(item => {
    const fingerprint = fingerprintText(item.body);
    let duplicate = false;
    let duplicateOf = null;
    let duplicateOfExisting = null;
    const notes = [];

    if (fingerprint && existingFingerprints.has(fingerprint)) {
      duplicate = true;
      duplicateOfExisting = existingFingerprints.get(fingerprint) || null;
    } else if (fingerprint && importedFingerprints.has(fingerprint)) {
      duplicate = true;
      duplicateOf = importedFingerprints.get(fingerprint);
    }

    if (fingerprint && !importedFingerprints.has(fingerprint)) {
      importedFingerprints.set(fingerprint, {
        id: item.id,
        title: item.title,
        number: item.number
      });
    }

    if (duplicateOfExisting) {
      notes.push(
        `This text matches chapter ${duplicateOfExisting.number} (${duplicateOfExisting.title}) already in the novel.`
      );
    } else if (duplicateOf) {
      notes.push(`This text matches “${duplicateOf.title}” earlier in this import.`);
    }
    if (item.numberAdjusted && item.detectedNumber !== null) {
      notes.push(
        `Chapter number changed from ${item.detectedNumber} to ${item.number} so numbers stay unique.`
      );
    }
    if (item.unidentified) {
      notes.push("No reliable chapter heading was found for this section.");
    }
    if (!item.body.trim()) {
      notes.push("This chapter has no text.");
    }

    return {
      ...item,
      wordCount: countWords(item.body),
      excerpt: collapseWhitespace(item.body).slice(0, 220),
      duplicate,
      duplicateOf,
      duplicateOfExisting,
      includeDefault: !duplicate,
      notes
    };
  });

  const explicitNumbers = items
    .map(item => item.detectedNumber)
    .filter(number => Number.isInteger(number));
  const missing = missingChapterReport(explicitNumbers);
  const duplicateCount = chapters.filter(chapter => chapter.duplicate).length;
  const unidentifiedCount = chapters.filter(chapter => chapter.unidentified).length;
  const numberAdjustedCount = chapters.filter(chapter => chapter.numberAdjusted).length;

  return {
    chapters,
    summary: {
      chapterCount: chapters.length,
      duplicateCount,
      unidentifiedCount,
      numberAdjustedCount,
      missingChapters: missing.missingChapters,
      missingRanges: missing.missingRanges,
      emptyCount: chapters.filter(chapter => !chapter.body.trim()).length
    }
  };
}

export function slugify(value, fallback = "imported-novel") {
  const slug = normalizeNewlines(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 64)
    .replace(/-+$/g, "");
  return slug || fallback;
}

export function uniqueSlug(base, taken) {
  const used = new Set(Array.from(taken, value => String(value)));
  const root = slugify(base);
  if (!used.has(root)) return root;
  let suffix = 2;
  while (used.has(`${root}-${suffix}`)) suffix += 1;
  return `${root}-${suffix}`;
}

export function renderChapterMarkdown(title, body) {
  const cleanTitle =
    collapseWhitespace(String(title ?? "").replace(/^#+\s*/, "")) || "Untitled chapter";
  const text = normalizeNewlines(body).trim();
  const firstLine = text.split("\n").find(line => line.trim()) || "";
  const bodyHeading = /^#\s+(.+)$/.exec(firstLine.trim());
  if (bodyHeading && collapseWhitespace(bodyHeading[1]) === cleanTitle) {
    return `${text}\n`;
  }
  if (!text) return `# ${cleanTitle}\n`;
  return `# ${cleanTitle}\n\n${text}\n`;
}
