import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { collapseWhitespace, parseMarkdown } from "../shared/markdown.js";
import {
  anchorContext,
  canonicalToken,
  detectChronologicalIntent,
  searchIndex,
  tokenize
} from "../server/retrieval.js";
import { loadLibrary } from "../server/library.js";
import { validateAnswer } from "../server/answer.js";
import { ProviderError } from "../server/providers/errors.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chapterPath = path.join(
  root,
  "novels",
  "gilded-fall",
  "chapters",
  "whats-beyond-the-sky.md"
);
const source = await fs.readFile(chapterPath, "utf8");
const parsed = parseMarkdown(source);
const library = await loadLibrary(root);
const novel = library.novelBySlug.get("gilded-fall");

test("chapter parser preserves prose, title, paragraph indices, and scene breaks", () => {
  assert.equal(parsed.title, "What's Beyond the Sky?");
  assert.equal(parsed.paragraphCount, 91);
  assert.equal(parsed.blocks.filter(block => block.type === "scene-break").length, 8);

  const paragraphs = parsed.blocks.filter(block => block.type === "paragraph");
  assert.equal(paragraphs.length, 91);
  assert.equal(paragraphs[0].paragraphIndex, 0);
  assert.equal(paragraphs[90].paragraphIndex, 90);
  assert.equal(paragraphs[0].text, "Jay laid on the rooftop, watching the clouds drift.");
  assert.equal(
    paragraphs.at(-1).text,
    "Then he turned toward the light and did not look back."
  );

  const flattenedSource = collapseWhitespace(source);
  for (const paragraph of paragraphs) {
    assert.ok(
      flattenedSource.includes(collapseWhitespace(paragraph.text)),
      `paragraph ${paragraph.paragraphIndex} should come from the chapter file`
    );
  }

  assert.ok(!parsed.blocks.some(
    block => block.type === "heading" && block.text === "What's Beyond the Sky?"
  ));
});

test("retrieval ranks the real rooftop passage and strips punctuation", () => {
  const results = searchIndex(novel.index, ["Jay rooftop watching clouds"], {
    limit: 5
  });
  assert.ok(results.length > 0);
  assert.equal(results[0].doc.id, "gilded-fall:ch:1:0");
  assert.deepEqual(tokenize("\"Jay's\" rooftop!"), ["jay", "rooftop"]);
  assert.equal(canonicalToken("deaths"), "death");
});

test("chronological intent and anchor context cover before/after questions", () => {
  assert.deepEqual(detectChronologicalIntent("What happened before this scene?"), {
    before: true,
    after: false
  });
  assert.deepEqual(detectChronologicalIntent("What happened next?"), {
    before: false,
    after: true
  });

  const anchor = novel.passageById.get("gilded-fall:ch:1:41");
  const before = anchorContext(novel.index, anchor, {
    beforeIntent: true,
    radius: 3
  });
  assert.deepEqual(
    before.map(result => result.doc.id),
    [
      "gilded-fall:ch:1:38",
      "gilded-fall:ch:1:39",
      "gilded-fall:ch:1:40"
    ]
  );

  const after = anchorContext(novel.index, anchor, {
    afterIntent: true,
    radius: 2
  });
  assert.deepEqual(
    after.map(result => result.doc.id),
    ["gilded-fall:ch:1:42", "gilded-fall:ch:1:43"]
  );
});

test("answer validation only keeps supplied citations and refuses unsupported confirmations", () => {
  const doc = novel.passageById.get("gilded-fall:ch:1:0");
  const docById = new Map([[doc.id, doc]]);
  const allowedIds = new Set([doc.id]);

  const valid = validateAnswer(JSON.stringify({
    answer: "Jay is on the rooftop watching the clouds.",
    status: "confirmed",
    claims: [{
      text: "Jay is on the rooftop.",
      status: "confirmed",
      evidence: [doc.id]
    }],
    citations: [doc.id],
    unanswered: []
  }), { allowedIds, docById });

  assert.equal(valid.status, "confirmed");
  assert.equal(valid.grounded, true);
  assert.equal(valid.citations[0].chapterNumber, 1);
  assert.equal(valid.citations[0].paragraphIndex, 0);

  const unsupported = validateAnswer(JSON.stringify({
    answer: "A character dies later.",
    status: "confirmed",
    claims: [],
    citations: ["gilded-fall:ch:99:99"],
    unanswered: []
  }), { allowedIds, docById });

  assert.equal(unsupported.status, "unanswered");
  assert.equal(unsupported.grounded, false);
  assert.equal(unsupported.citations.length, 0);

  assert.throws(
    () => validateAnswer("not json", { allowedIds, docById }),
    error => error instanceof ProviderError && error.code === "provider_response"
  );
});

test("library exposes exactly the two unchanged chapter files", () => {
  assert.equal(library.stats.novels, 1);
  assert.equal(library.stats.chapters, 2);
  assert.equal(library.stats.passages, 158);
  assert.deepEqual(
    novel.chapters.map(chapter => chapter.number),
    [1, 2]
  );
  assert.deepEqual(
    novel.chapters.map(chapter => chapter.file),
    [
      "novels/gilded-fall/chapters/whats-beyond-the-sky.md",
      "novels/gilded-fall/chapters/falling.md"
    ]
  );
});
