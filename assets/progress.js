const PREFIX = "bookroom.progress.v2.";

function clampFraction(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(1, Math.max(0, number));
}

function progressKey(slug) {
  return `${PREFIX}${slug}`;
}

function safeParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function normaliseProgress(value) {
  if (!value || typeof value !== "object") return null;
  const positions = {};
  if (value.positions && typeof value.positions === "object") {
    for (const [key, position] of Object.entries(value.positions)) {
      const chapterNumber = Number(key);
      if (!Number.isInteger(chapterNumber) || !position || typeof position !== "object") continue;
      positions[chapterNumber] = {
        fraction: clampFraction(position.fraction),
        anchorParagraph: Number.isInteger(position.anchorParagraph)
          ? position.anchorParagraph
          : null,
        completed: Boolean(position.completed),
        updatedAt: Number(position.updatedAt) || 0
      };
    }
  }
  return {
    currentChapter: Number.isInteger(value.currentChapter) ? value.currentChapter : null,
    positions,
    updatedAt: Number(value.updatedAt) || 0
  };
}

function readLegacy(slug, book) {
  if (!book) return null;
  const legacy = safeParse(localStorage.getItem(`bookroom-${slug}-progress`));
  if (!legacy || !Number.isInteger(legacy.last)) return null;
  const chapter = book.chapters[legacy.last];
  if (!chapter) return null;
  return {
    currentChapter: chapter.number,
    positions: {
      [chapter.number]: {
        fraction: 0,
        anchorParagraph: null,
        completed: false,
        updatedAt: Date.now()
      }
    },
    updatedAt: Date.now()
  };
}

export function readProgress(slug, book = null) {
  try {
    const current = normaliseProgress(safeParse(localStorage.getItem(progressKey(slug))));
    if (current) return current;
    const legacy = readLegacy(slug, book);
    if (legacy) {
      saveProgress(slug, legacy);
      return legacy;
    }
  } catch {
    // Storage can be unavailable in strict privacy modes.
  }
  return { currentChapter: null, positions: {}, updatedAt: 0 };
}

export function saveProgress(slug, progress) {
  try {
    localStorage.setItem(progressKey(slug), JSON.stringify(progress));
  } catch {
    // Reading still works when storage is unavailable.
  }
}

export function saveReadingLocation(slug, book, {
  chapterNumber,
  fraction,
  anchorParagraph = null
}) {
  if (!Number.isInteger(chapterNumber)) return readProgress(slug, book);
  const chapter = book?.chapters.find(item => item.number === chapterNumber);
  if (!chapter) return readProgress(slug, book);

  const progress = readProgress(slug, book);
  const previous = progress.positions[chapterNumber] || {};
  const safeFraction = clampFraction(fraction);
  progress.positions[chapterNumber] = {
    fraction: safeFraction,
    anchorParagraph: Number.isInteger(anchorParagraph)
      ? anchorParagraph
      : (previous.anchorParagraph ?? null),
    completed: Boolean(previous.completed) || safeFraction >= 0.95,
    updatedAt: Date.now()
  };
  progress.currentChapter = chapterNumber;
  progress.updatedAt = Date.now();
  saveProgress(slug, progress);
  return progress;
}

export function getChapterPosition(progress, chapterNumber) {
  return progress.positions[chapterNumber] || {
    fraction: 0,
    anchorParagraph: null,
    completed: false,
    updatedAt: 0
  };
}

export function percentForPosition(book, chapterNumber, fraction) {
  if (!book?.chapters.length) return 0;
  const index = book.chapters.findIndex(chapter => chapter.number === chapterNumber);
  if (index < 0) return 0;
  return Math.min(100, Math.max(0,
    ((index + clampFraction(fraction)) / book.chapters.length) * 100
  ));
}

export function getContinueTarget(book, progress = readProgress(book?.slug, book)) {
  const chapters = book?.chapters || [];
  if (!chapters.length) {
    return { started: false, finished: false, chapter: null, fraction: 0, anchorParagraph: null, percent: 0 };
  }

  if (!progress.currentChapter) {
    return {
      started: Object.keys(progress.positions).length > 0,
      finished: false,
      chapter: chapters[0],
      fraction: 0,
      anchorParagraph: null,
      percent: 0
    };
  }

  const index = chapters.findIndex(chapter => chapter.number === progress.currentChapter);
  if (index < 0) {
    return {
      started: false,
      finished: false,
      chapter: chapters[0],
      fraction: 0,
      anchorParagraph: null,
      percent: 0
    };
  }

  const position = getChapterPosition(progress, progress.currentChapter);
  const lastIndex = chapters.length - 1;

  if (index === lastIndex && position.fraction >= 0.97) {
    return {
      started: true,
      finished: true,
      chapter: chapters[0],
      fraction: 0,
      anchorParagraph: null,
      percent: 100
    };
  }

  if (position.completed && index < lastIndex) {
    const next = chapters[index + 1];
    return {
      started: true,
      finished: false,
      chapter: next,
      fraction: 0,
      anchorParagraph: null,
      percent: ((index + 1) / chapters.length) * 100
    };
  }

  return {
    started: true,
    finished: false,
    chapter: chapters[index],
    fraction: position.fraction,
    anchorParagraph: position.anchorParagraph,
    percent: percentForPosition(book, chapters[index].number, position.fraction)
  };
}

export function chapterReadingState(book, progress, chapter) {
  const position = getChapterPosition(progress, chapter.number);
  if (position.completed) return "read";
  if (progress.currentChapter === chapter.number && position.fraction > 0) return "reading";
  const target = getContinueTarget(book, progress);
  if (target.chapter?.number === chapter.number && target.started) return "reading";
  return "unread";
}
