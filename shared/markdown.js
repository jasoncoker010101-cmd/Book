/**
 * Shared chapter parser used by both the static reader and the AI service.
 *
 * Paragraph indices returned here are the same indices the reader writes to
 * `data-paragraph`, so a citation can always be resolved back to the exact
 * paragraph that produced it.
 */

const SCENE_BREAK = /^(?:\*{3,}|-{3,}|_{3,}|(?:\*\s*){3,})$/;
const HEADING = /^(#{1,6})\s+(.*)$/;

function normaliseNewlines(source) {
  return String(source ?? "").replace(/\r\n?/g, "\n");
}

/**
 * Split markdown-ish chapter prose into display blocks without changing any
 * words. Only the leading level-one heading is removed from the body: it is
 * returned as the chapter title and is rendered by the page chrome instead.
 */
export function parseMarkdown(source) {
  const text = normaliseNewlines(source);
  const lines = text.split("\n");
  const raw = [];
  let current = [];

  const flush = () => {
    if (!current.length) return;
    raw.push({ type: "text", text: current.join("\n").trim() });
    current = [];
  };

  for (const line of lines) {
    if (!line.trim()) {
      flush();
      continue;
    }

    const heading = HEADING.exec(line.trim());
    if (heading) {
      flush();
      raw.push({
        type: "heading",
        level: heading[1].length,
        text: heading[2].trim()
      });
      continue;
    }

    if (SCENE_BREAK.test(line.trim())) {
      flush();
      raw.push({ type: "scene-break", marker: line.trim() });
      continue;
    }

    current.push(line);
  }
  flush();

  let title = null;
  const blocks = [];
  let paragraphIndex = 0;
  let wordCount = 0;

  raw.forEach((block, index) => {
    if (
      index === 0 &&
      block.type === "heading" &&
      block.level === 1
    ) {
      title = block.text;
      return;
    }

    if (block.type === "heading") {
      wordCount += countWords(block.text);
      blocks.push({
        type: "heading",
        level: block.level,
        text: block.text
      });
      return;
    }

    if (block.type === "scene-break") {
      blocks.push({
        type: "scene-break",
        marker: block.marker
      });
      return;
    }

    if (!block.text) return;
    wordCount += countWords(block.text);
    blocks.push({
      type: "paragraph",
      paragraphIndex,
      text: block.text
    });
    paragraphIndex += 1;
  });

  return {
    title,
    blocks,
    paragraphCount: paragraphIndex,
    wordCount
  };
}

export function countWords(value) {
  const words = String(value ?? "").trim().match(/[\p{L}\p{N}'’]+/gu);
  return words ? words.length : 0;
}

/** Collapse whitespace for labels and comparisons. */
export function collapseWhitespace(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}
