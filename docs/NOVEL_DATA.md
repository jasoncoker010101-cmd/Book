# Novel, chapter, and reference data

The reader and assistant both read the files under `novels/`. Chapter prose is not copied into JavaScript and should never be rewritten as part of a website change.

## Library index

`novels/index.json` lists every novel:

```json
{
  "novels": [
    {
      "slug": "gilded-fall",
      "path": "novels/gilded-fall/book.json"
    }
  ]
}
```

Rules:

- `slug` must match `^[a-z0-9][a-z0-9-]{0,63}$`.
- Each novel needs a unique slug.
- The path points to that novel's `book.json`.

The library, book page, reader, and assistant all discover novels from this file. Adding a novel does not require changing the assistant code.

## Book metadata

Example:

```json
{
  "title": "Gilded Fall",
  "description": "A short book description.",
  "genre": "Fantasy",
  "chapters": [
    {
      "number": 1,
      "title": "What's Beyond the Sky?",
      "file": "chapters/whats-beyond-the-sky.md"
    }
  ],
  "references": [
    "lore/example.md"
  ]
}
```

`references` is optional. Chapter files are resolved relative to the directory containing `book.json`.

## Chapter files

A chapter is a UTF-8 Markdown or text file referenced by `book.json`.

- The first level-one heading (`# Title`) becomes the displayed chapter title.
- Other headings remain in the reading flow.
- Blank lines separate paragraphs.
- Scene-break lines such as `***`, `---`, or `___` remain scene breaks.
- Paragraph text is not rewritten.

The reader assigns each body paragraph an index starting at `0`. The assistant uses the same indices, which is why a citation can open the exact chapter and highlight the exact paragraph.

Do not reorder or merge paragraphs casually: paragraph indices are how saved citations and reading anchors resolve. If chapter prose must change, the author should make that change explicitly, then the site will parse the new file.

## Lore and worldbuilding files

For each novel, the assistant reads these optional directories recursively:

- `lore/`
- `worldbuilding/`
- `notes/`
- `reference/`

Supported extensions are `.md`, `.markdown`, and `.txt`. Files listed in `book.references` are also included, even if they live elsewhere under the book directory.

Limits and behavior:

- At most 200 reference files per novel.
- Reference paragraphs are searchable evidence, separate from chapters.
- Reference citations do not pretend to be chapter paragraphs.
- Files that describe theories, drafts, or unresolved ideas should say so in their own text. The assistant prompt tells the model not to present speculation as confirmed.

The empty `lore/.gitkeep` keeps the directory available without inventing any lore.

## What the assistant can answer

Questions are matched against chapter and reference passages. The assistant then receives only the retrieved passages and must answer from them.

It can support questions such as:

- Where a character appears or what happens in a scene.
- Who or what is involved in an event, when the text states it.
- What precedes or follows the current scene.
- Which chapter introduces a character or idea.
- Whether the available chapters contain an answer at all.

It must return an unanswered result when the supplied files do not establish an answer. It does not know unpublished chapters and must not invent them.

Retrieval quality is still retrieval: a question that uses no names or concepts from the text may retrieve weak passages. Provider-assisted query expansion helps resolve pronouns and synonyms, but it is not a guarantee that every reasonable phrasing will find every passage.

## Reader notes are separate from canon

The notebook's chapter notes and character notes are private browser annotations. They are not written into `novels/`, are not included in assistant retrieval, and do not establish canon. Only chapter and reference files under `novels/` are used as assistant evidence.

Across-chapter search also reads the actual chapter files at request time. Adding a chapter to `book.json` makes it available to the reader and search without a code change.

## Adding a novel without changing AI code

1. Create `novels/<slug>/book.json`.
2. Add chapter files under `novels/<slug>/chapters/`.
3. Optionally add `lore/`, `worldbuilding/`, `notes/`, or `reference/` files.
4. Add the novel to `novels/index.json`.
5. Restart the Node server or wait for `CORPUS_RELOAD_MS` to reload its cache.
6. Reload the static site.

The reader's chapter count, book page, chapter list, assistant retrieval, and citations all derive from these files.
