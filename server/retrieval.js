/**
 * A small in-memory BM25 index. Retrieval happens over paragraph-sized
 * passages, which keeps citations precise and keeps memory use predictable for
 * a personal library. The assistant adds AI query expansion and then reads the
 * retrieved passages itself, so retrieval is not limited to exact phrases.
 */

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "but", "by", "can",
  "could", "did", "do", "does", "for", "from", "had", "has", "have", "he",
  "her", "hers", "him", "his", "how", "i", "if", "in", "into", "is", "it",
  "its", "me", "my", "of", "on", "or", "our", "she", "should", "so", "that",
  "the", "their", "them", "then", "there", "these", "they", "this", "those",
  "to", "was", "we", "were", "what", "when", "where", "which", "who", "whom",
  "why", "will", "with", "would", "you", "your"
]);

const IRREGULAR = new Map([
  ["dies", "die"],
  ["died", "die"],
  ["dying", "die"],
  ["death", "die"],
  ["dead", "die"],
  ["killed", "kill"],
  ["killing", "kill"],
  ["kills", "kill"],
  ["children", "child"],
  ["men", "man"],
  ["women", "woman"]
]);

export function canonicalToken(token) {
  const value = token.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  if (IRREGULAR.has(value)) return IRREGULAR.get(value);
  if (value.length > 4 && value.endsWith("ies")) {
    return value.slice(0, -3) + "y";
  }
  if (value.length > 6 && value.endsWith("ing")) {
    return value.slice(0, -3);
  }
  if (value.length > 5 && value.endsWith("ed")) {
    return value.slice(0, -2);
  }
  if (value.length > 4 && value.endsWith("s") && !value.endsWith("ss")) {
    return value.slice(0, -1);
  }
  return value;
}

export function tokenize(value, { keepStopwords = false } = {}) {
  const words = String(value ?? "").toLowerCase().match(/[\p{L}\p{N}'’]+/gu) || [];
  const tokens = [];
  for (const word of words) {
    const clean = word.replace(/['’]s$/, "").replace(/^['’]|['’]$/g, "");
    if (!clean) continue;
    if (!keepStopwords && STOPWORDS.has(clean)) continue;
    tokens.push(canonicalToken(clean));
  }
  return tokens;
}

export function normalisePhrase(value) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildIndex(docs) {
  const postings = new Map();
  const lengths = [];
  let totalLength = 0;

  docs.forEach((doc, docIndex) => {
    const tokens = tokenize(doc.text);
    lengths.push(tokens.length);
    totalLength += tokens.length;
    const frequencies = new Map();
    for (const token of tokens) {
      frequencies.set(token, (frequencies.get(token) || 0) + 1);
    }
    for (const [token, frequency] of frequencies) {
      if (!postings.has(token)) postings.set(token, new Map());
      postings.get(token).set(docIndex, frequency);
    }
  });

  return {
    docs,
    postings,
    lengths,
    averageLength: docs.length ? totalLength / docs.length : 0,
    normalized: docs.map(doc => normalisePhrase(doc.text))
  };
}

function termScores(index, term, weight, k1, b, scores) {
  const posting = index.postings.get(term);
  if (!posting) return;
  const documentCount = index.docs.length;
  const documentFrequency = posting.size;
  const idf = Math.log(1 + (documentCount - documentFrequency + 0.5) / (documentFrequency + 0.5));

  for (const [docIndex, frequency] of posting) {
    const length = index.lengths[docIndex] || 0;
    const denominator = frequency + k1 * (1 - b + b * (length / (index.averageLength || 1)));
    const score = idf * ((frequency * (k1 + 1)) / (denominator || 1));
    scores[docIndex] = (scores[docIndex] || 0) + score * weight;
  }
}

/**
 * @param {object} index Built by buildIndex.
 * @param {string[]} queries The reader question plus AI-expanded searches.
 * @param {object} options Anchor text, chronological intent, limit.
 */
export function searchIndex(index, queries, options = {}) {
  const {
    anchorText = "",
    anchorSeq = null,
    beforeIntent = false,
    afterIntent = false,
    limit = 32
  } = options;

  if (!index.docs.length) return [];

  const termWeights = new Map();
  for (const query of queries) {
    for (const token of tokenize(query)) {
      termWeights.set(token, Math.max(termWeights.get(token) || 0, 1));
    }
  }
  for (const token of tokenize(anchorText)) {
    termWeights.set(token, Math.max(termWeights.get(token) || 0, 0.4));
  }

  if (!termWeights.size) return [];

  const k1 = 1.2;
  const b = 0.75;
  const scores = new Array(index.docs.length).fill(0);

  for (const [term, weight] of termWeights) {
    termScores(index, term, weight, k1, b, scores);
  }

  for (const query of queries) {
    const phrase = normalisePhrase(query);
    const wordCount = phrase.split(" ").filter(Boolean).length;
    if (wordCount < 2 || wordCount > 6 || phrase.length > 72) continue;
    index.normalized.forEach((text, docIndex) => {
      if (text.includes(phrase)) scores[docIndex] += 1.4;
    });
  }

  const ranked = [];
  index.docs.forEach((doc, docIndex) => {
    let score = scores[docIndex] || 0;
    if (score <= 0) return;

    if (anchorSeq !== null && Number.isFinite(doc.seq)) {
      if (beforeIntent && doc.seq < anchorSeq) score *= 1.12;
      if (beforeIntent && doc.seq > anchorSeq) score *= 0.9;
      if (afterIntent && doc.seq > anchorSeq) score *= 1.12;
      if (afterIntent && doc.seq < anchorSeq) score *= 0.9;
    }

    ranked.push({ doc, score });
  });

  ranked.sort((a, b) => b.score - a.score);
  return ranked.slice(0, limit);
}

export function detectChronologicalIntent(question) {
  const text = String(question ?? "").toLowerCase();
  return {
    before: /\b(before|earlier|previously|prior|leading up|what led)\b/.test(text),
    after: /\b(after|afterwards|later|next|following|what happens next)\b/.test(text)
  };
}

/**
 * Return passages next to the reader's current position. Keyword search alone
 * cannot answer "what happened before this scene", because the question often
 * contains no words from the surrounding prose. These low-scored neighbours
 * are merged after normal search results, and only for chapter anchors.
 */
export function anchorContext(index, anchor, {
  beforeIntent = false,
  afterIntent = false,
  radius = 8
} = {}) {
  if (!anchor || !Number.isFinite(anchor.seq)) return [];

  const chapterDocs = index.docs.filter(
    doc => doc.sourceType === "chapter" && Number.isFinite(doc.seq)
  );
  const position = chapterDocs.findIndex(doc => doc.id === anchor.id);
  if (position < 0) return [];

  const selected = [];
  if (beforeIntent || !afterIntent) {
    for (
      let offset = Math.min(radius, position);
      offset >= 1;
      offset -= 1
    ) {
      selected.push(chapterDocs[position - offset]);
    }
  }
  if (afterIntent) {
    for (
      let offset = 1;
      offset <= radius && position + offset < chapterDocs.length;
      offset += 1
    ) {
      selected.push(chapterDocs[position + offset]);
    }
  }

  return selected.map((doc, indexInContext) => ({
    doc,
    score: Math.max(0.05, 0.4 - indexInContext * 0.02)
  }));
}
