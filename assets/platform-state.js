const LIBRARY_KEY = "bookroom.library.v1";
const NOTES_KEY = "bookroom.study.v1";

function safeParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function readObject(key) {
  try {
    const value = safeParse(localStorage.getItem(key));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function writeObject(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The feature still works for this visit when storage is unavailable.
  }
}

function newId(prefix) {
  const random = globalThis.crypto?.randomUUID?.() ||
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}-${random}`;
}

function dayKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dayNumber(key) {
  const [year, month, day] = String(key).split("-").map(Number);
  if (!year || !month || !day) return null;
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

function normaliseLibrary(raw) {
  const favorites = {};
  if (raw.favorites && typeof raw.favorites === "object") {
    for (const [slug, value] of Object.entries(raw.favorites)) {
      if (typeof slug === "string" && value === true) favorites[slug] = true;
    }
  }

  const history = Array.isArray(raw.history)
    ? raw.history
      .filter(item => item && typeof item.slug === "string" && Number.isInteger(item.chapterNumber))
      .map(item => ({
        slug: item.slug,
        chapterNumber: item.chapterNumber,
        chapterTitle: typeof item.chapterTitle === "string" ? item.chapterTitle : "",
        at: Number(item.at) || 0
      }))
      .slice(0, 30)
    : [];

  const stats = {};
  if (raw.stats && typeof raw.stats === "object") {
    for (const [slug, value] of Object.entries(raw.stats)) {
      if (!value || typeof value !== "object") continue;
      const days = Array.isArray(value.days)
        ? [...new Set(value.days.filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day)))].sort().slice(-120)
        : [];
      stats[slug] = {
        seconds: Math.max(0, Math.floor(Number(value.seconds) || 0)),
        sessions: Math.max(0, Math.floor(Number(value.sessions) || 0)),
        days,
        updatedAt: Number(value.updatedAt) || 0
      };
    }
  }

  return { favorites, history, stats };
}

function normaliseAnnotations(raw) {
  const byNovel = {};
  if (raw.byNovel && typeof raw.byNovel === "object") {
    for (const [slug, value] of Object.entries(raw.byNovel)) {
      if (!value || typeof value !== "object") continue;
      const chapterNotes = {};
      if (value.chapterNotes && typeof value.chapterNotes === "object") {
        for (const [chapter, note] of Object.entries(value.chapterNotes)) {
          const number = Number(chapter);
          if (!Number.isInteger(number)) continue;
          const text = typeof note === "string"
            ? note
            : (note && typeof note.text === "string" ? note.text : "");
          if (!text.trim()) continue;
          chapterNotes[number] = {
            text: text.slice(0, 12000),
            updatedAt: Number(note?.updatedAt) || 0
          };
        }
      }

      const saved = Array.isArray(value.saved)
        ? value.saved
          .filter(item => item &&
            Number.isInteger(item.chapterNumber) &&
            Number.isInteger(item.paragraphIndex) &&
            Number.isInteger(item.start) &&
            Number.isInteger(item.end) &&
            item.end > item.start &&
            typeof item.text === "string")
          .map(item => ({
            id: typeof item.id === "string" ? item.id : newId("passage"),
            chapterNumber: item.chapterNumber,
            paragraphIndex: item.paragraphIndex,
            start: Math.max(0, item.start),
            end: Math.max(0, item.end),
            text: item.text.slice(0, 4000),
            note: typeof item.note === "string" ? item.note.slice(0, 2000) : "",
            createdAt: Number(item.createdAt) || 0
          }))
          .slice(-300)
        : [];

      const bookmarks = Array.isArray(value.bookmarks)
        ? value.bookmarks
          .filter(item => item && Number.isInteger(item.chapterNumber))
          .map(item => ({
            id: typeof item.id === "string" ? item.id : newId("mark"),
            chapterNumber: item.chapterNumber,
            paragraphIndex: Number.isInteger(item.paragraphIndex) ? item.paragraphIndex : null,
            chapterTitle: typeof item.chapterTitle === "string" ? item.chapterTitle : "",
            createdAt: Number(item.createdAt) || 0
          }))
          .slice(-100)
        : [];

      const characters = Array.isArray(value.characters)
        ? value.characters
          .filter(item => item && typeof item.name === "string" && item.name.trim())
          .map(item => ({
            id: typeof item.id === "string" ? item.id : newId("character"),
            name: item.name.trim().slice(0, 120),
            note: typeof item.note === "string" ? item.note.slice(0, 6000) : "",
            updatedAt: Number(item.updatedAt) || 0
          }))
          .slice(-200)
        : [];

      byNovel[slug] = { chapterNotes, saved, bookmarks, characters };
    }
  }
  return { byNovel };
}

function emptyAnnotations() {
  return { chapterNotes: {}, saved: [], bookmarks: [], characters: [] };
}

export function readLibraryState() {
  return normaliseLibrary(readObject(LIBRARY_KEY));
}

function writeLibraryState(state) {
  writeObject(LIBRARY_KEY, normaliseLibrary(state));
}

export function isFavorite(slug) {
  return readLibraryState().favorites[slug] === true;
}

export function toggleFavorite(slug) {
  if (typeof slug !== "string" || !slug) return false;
  const state = readLibraryState();
  const next = !state.favorites[slug];
  if (next) state.favorites[slug] = true;
  else delete state.favorites[slug];
  writeLibraryState(state);
  return next;
}

export function favoriteSlugs() {
  return Object.keys(readLibraryState().favorites);
}

export function recordHistory({ slug, chapterNumber, chapterTitle }) {
  if (typeof slug !== "string" || !Number.isInteger(chapterNumber)) return;
  const state = readLibraryState();
  const now = Date.now();
  const entry = {
    slug,
    chapterNumber,
    chapterTitle: typeof chapterTitle === "string" ? chapterTitle : "",
    at: now
  };
  state.history = [
    entry,
    ...state.history.filter(item => !(item.slug === slug && item.chapterNumber === chapterNumber))
  ].slice(0, 30);
  writeLibraryState(state);
}

export function historyFor(slug = null, limit = 8) {
  const history = readLibraryState().history;
  return (slug ? history.filter(item => item.slug === slug) : history).slice(0, limit);
}

export function beginReadingSession(slug) {
  if (typeof slug !== "string" || !slug) return;
  const state = readLibraryState();
  const current = state.stats[slug] || { seconds: 0, sessions: 0, days: [], updatedAt: 0 };
  state.stats[slug] = {
    ...current,
    sessions: current.sessions + 1,
    days: [...new Set([...current.days, dayKey()])].sort().slice(-120),
    updatedAt: Date.now()
  };
  writeLibraryState(state);
}

export function addReadingTime(slug, seconds) {
  const amount = Math.floor(Number(seconds));
  if (typeof slug !== "string" || !slug || !Number.isFinite(amount) || amount <= 0) return;
  const state = readLibraryState();
  const current = state.stats[slug] || { seconds: 0, sessions: 0, days: [], updatedAt: 0 };
  state.stats[slug] = {
    ...current,
    seconds: current.seconds + Math.min(amount, 3600),
    days: [...new Set([...current.days, dayKey()])].sort().slice(-120),
    updatedAt: Date.now()
  };
  writeLibraryState(state);
}

export function statsFor(slug) {
  const stats = readLibraryState().stats[slug];
  return stats || { seconds: 0, sessions: 0, days: [], updatedAt: 0 };
}

export function aggregateReadingStats(slugs = null) {
  const state = readLibraryState();
  const wanted = Array.isArray(slugs) ? new Set(slugs) : null;
  let seconds = 0;
  let sessions = 0;
  const days = new Set();
  for (const [slug, item] of Object.entries(state.stats)) {
    if (wanted && !wanted.has(slug)) continue;
    seconds += item.seconds;
    sessions += item.sessions;
    for (const day of item.days) days.add(day);
  }
  return {
    seconds,
    sessions,
    days: [...days].sort(),
    streak: readingStreak(days)
  };
}

export function readingStreak(days) {
  const numbers = new Set(
    [...days].map(dayNumber).filter(number => Number.isFinite(number))
  );
  if (!numbers.size) return 0;
  const today = dayNumber(dayKey());
  let cursor = numbers.has(today) ? today : numbers.has(today - 1) ? today - 1 : null;
  if (cursor === null) return 0;
  let count = 0;
  while (numbers.has(cursor)) {
    count += 1;
    cursor -= 1;
  }
  return count;
}

export function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (total < 60) return total === 1 ? "1 second" : `${total} seconds`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

export function formatWhen(timestamp) {
  const value = Number(timestamp);
  if (!value) return "";
  const diff = Date.now() - value;
  if (diff < 60000) return "Just now";
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
  try {
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(value);
  } catch {
    return "";
  }
}

export function readStudyState() {
  return normaliseAnnotations(readObject(NOTES_KEY));
}

function writeStudyState(state) {
  writeObject(NOTES_KEY, normaliseAnnotations(state));
}

export function annotationsFor(slug) {
  const state = readStudyState();
  return state.byNovel[slug] || emptyAnnotations();
}

function mutateNovel(slug, mutate) {
  const state = readStudyState();
  const novel = state.byNovel[slug] || emptyAnnotations();
  mutate(novel);
  state.byNovel[slug] = novel;
  writeStudyState(state);
  return novel;
}

export function saveChapterNote(slug, chapterNumber, text) {
  if (!Number.isInteger(chapterNumber)) return;
  mutateNovel(slug, novel => {
    const value = String(text || "").slice(0, 12000);
    if (!value.trim()) delete novel.chapterNotes[chapterNumber];
    else novel.chapterNotes[chapterNumber] = { text: value, updatedAt: Date.now() };
  });
}

export function addSavedPassage(slug, passage) {
  if (!passage || !Number.isInteger(passage.chapterNumber)) return null;
  const entry = {
    id: newId("passage"),
    chapterNumber: passage.chapterNumber,
    paragraphIndex: Number.isInteger(passage.paragraphIndex) ? passage.paragraphIndex : 0,
    start: Math.max(0, Number(passage.start) || 0),
    end: Math.max(0, Number(passage.end) || 0),
    text: String(passage.text || "").slice(0, 4000),
    note: "",
    createdAt: Date.now()
  };
  if (entry.end <= entry.start || !entry.text.trim()) return null;
  mutateNovel(slug, novel => {
    novel.saved = [...novel.saved, entry].slice(-300);
  });
  return entry;
}

export function removeSavedPassage(slug, id) {
  mutateNovel(slug, novel => {
    novel.saved = novel.saved.filter(item => item.id !== id);
  });
}

export function updateSavedPassageNote(slug, id, note) {
  mutateNovel(slug, novel => {
    const item = novel.saved.find(entry => entry.id === id);
    if (item) item.note = String(note || "").slice(0, 2000);
  });
}

export function addBookmark(slug, bookmark) {
  if (!bookmark || !Number.isInteger(bookmark.chapterNumber)) return null;
  const state = readStudyState();
  const existing = state.byNovel[slug]?.bookmarks || [];
  const paragraph = Number.isInteger(bookmark.paragraphIndex) ? bookmark.paragraphIndex : null;
  const duplicate = existing.find(item =>
    item.chapterNumber === bookmark.chapterNumber && item.paragraphIndex === paragraph
  );
  if (duplicate) return duplicate;

  const entry = {
    id: newId("mark"),
    chapterNumber: bookmark.chapterNumber,
    paragraphIndex: paragraph,
    chapterTitle: String(bookmark.chapterTitle || "").slice(0, 220),
    createdAt: Date.now()
  };
  mutateNovel(slug, novel => {
    novel.bookmarks = [...novel.bookmarks, entry].slice(-100);
  });
  return entry;
}

export function removeBookmark(slug, id) {
  mutateNovel(slug, novel => {
    novel.bookmarks = novel.bookmarks.filter(item => item.id !== id);
  });
}

export function addCharacterNote(slug, name, note) {
  const trimmed = String(name || "").trim();
  if (!trimmed) return null;
  const entry = {
    id: newId("character"),
    name: trimmed.slice(0, 120),
    note: String(note || "").slice(0, 6000),
    updatedAt: Date.now()
  };
  mutateNovel(slug, novel => {
    const current = novel.characters.find(
      item => item.name.toLowerCase() === entry.name.toLowerCase()
    );
    if (current) {
      current.note = entry.note;
      current.updatedAt = Date.now();
      entry.id = current.id;
    } else {
      novel.characters = [...novel.characters, entry].slice(-200);
    }
  });
  return entry;
}

export function removeCharacterNote(slug, id) {
  mutateNovel(slug, novel => {
    novel.characters = novel.characters.filter(item => item.id !== id);
  });
}

export function annotationCounts(slug) {
  const annotations = annotationsFor(slug);
  return {
    notes: Object.values(annotations.chapterNotes).filter(item => item.text.trim()).length,
    saved: annotations.saved.length,
    bookmarks: annotations.bookmarks.length,
    characters: annotations.characters.length,
    total: Object.values(annotations.chapterNotes).filter(item => item.text.trim()).length +
      annotations.saved.length + annotations.bookmarks.length + annotations.characters.length
  };
}

export function studyKey() {
  return NOTES_KEY;
}

export function libraryKey() {
  return LIBRARY_KEY;
}
