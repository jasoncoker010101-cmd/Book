const NAMED_ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
  ["mdash", "—"],
  ["ndash", "–"],
  ["hellip", "…"],
  ["lsquo", "‘"],
  ["rsquo", "’"],
  ["ldquo", "“"],
  ["rdquo", "”"],
  ["copy", "©"],
  ["reg", "®"],
  ["trade", "™"]
]);

export function decodeEntities(value) {
  return String(value ?? "").replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|([a-z][a-z0-9]+));/gi,
    (match, decimal, hex, named) => {
      if (decimal) {
        const code = Number(decimal);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      if (hex) {
        const code = Number.parseInt(hex, 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      return NAMED_ENTITIES.get(String(named).toLowerCase()) ?? match;
    }
  );
}

function attributesForTag(tag) {
  const attributes = new Map();
  const pattern = /([a-zA-Z_:][a-zA-Z0-9:._-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match;
  while ((match = pattern.exec(tag))) {
    attributes.set(
      match[1].toLowerCase(),
      decodeEntities(match[2] ?? match[3] ?? match[4] ?? "")
    );
  }
  return attributes;
}

export function extractMetaTags(html) {
  const meta = new Map();
  const tags = String(html ?? "").match(/<meta\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const attributes = attributesForTag(tag);
    const key = (
      attributes.get("property") ||
      attributes.get("name") ||
      attributes.get("itemprop") ||
      ""
    ).toLowerCase();
    const content = attributes.get("content");
    if (key && content && !meta.has(key)) meta.set(key, content.trim());
  }
  return meta;
}

function firstMeta(meta, keys) {
  for (const key of keys) {
    const value = meta.get(key);
    if (value) return value;
  }
  return "";
}

function textOf(fragment) {
  return decodeEntities(String(fragment ?? "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function pickBody(html) {
  const article = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html);
  if (article && article[1].trim()) return article[1];
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  if (main && main[1].trim()) return main[1];
  const body = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  return body ? body[1] : html;
}

/**
 * Convert a public HTML page into plain chapter text. Navigation, scripts and
 * forms are discarded; headings become Markdown headings so the same chapter
 * detector used for uploads can find boundaries.
 */
export function htmlToText(html, { wholeDocument = false } = {}) {
  let source = wholeDocument ? String(html ?? "") : pickBody(String(html ?? ""));
  source = source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|template|canvas|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(nav|header|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi, "");

  source = source
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, (_, content) => `\n\n# ${textOf(content)}\n\n`)
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, (_, content) => `\n\n# ${textOf(content)}\n\n`)
    .replace(/<h([3-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, __, content) => `\n\n${textOf(content)}\n\n`)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|li|blockquote|tr|td|th|dd|dt|pre)>/gi, "\n\n")
    .replace(/<hr\b[^>]*>/gi, "\n\n");

  return decodeEntities(source.replace(/<[^>]*>/g, ""))
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map(line => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractHtmlDocument(html) {
  const source = String(html ?? "");
  const meta = extractMetaTags(source);
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(source);
  const bookTitle = firstMeta(meta, [
    "og:novel:book_name",
    "og:novel:book_title",
    "book:title",
    "citation_book_title"
  ]);
  const chapterTitle = firstMeta(meta, [
    "og:novel:chapter_name",
    "chapter:title",
    "citation_chapter_title"
  ]);
  const author = firstMeta(meta, [
    "og:novel:author",
    "book:author",
    "citation_author",
    "author"
  ]);
  const pageTitle = collapsePageTitle(
    firstMeta(meta, ["og:title", "twitter:title"]) ||
      (titleTag ? decodeEntities(titleTag[1]) : "")
  );

  return {
    bookTitle: bookTitle || "",
    chapterTitle: chapterTitle || "",
    author: author || "",
    pageTitle,
    text: htmlToText(source)
  };
}

function collapsePageTitle(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}
