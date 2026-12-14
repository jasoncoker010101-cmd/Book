const state = {
  novel: null,
  novelTitle: null,
  chapterNumber: null,
  chapterTitle: null,
  paragraphIndex: null
};

export function setReaderContext(patch) {
  Object.assign(state, patch);
}

export function getReaderContext() {
  return { ...state };
}
