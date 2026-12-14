import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

import JSZip from "jszip";

import { createLibraryStore, createServer } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import { buildProviders } from "../server/providers/index.js";
import { createImporterService } from "../server/importers/service.js";
import { searchIndex } from "../server/retrieval.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const realChapterPaths = {
  "whats-beyond-the-sky.md": path.join(
    root,
    "novels",
    "gilded-fall",
    "chapters",
    "whats-beyond-the-sky.md"
  ),
  "falling.md": path.join(root, "novels", "gilded-fall", "chapters", "falling.md")
};
const expectedHashes = {
  "whats-beyond-the-sky.md": "c5265caed5f41f54f1ca51023fda46d4665df3e3db1fd0d6f13c386961eb18f8",
  "falling.md": "f544467420367af5e63c8113a4a947ab9b7ac9ea94671c7f0479d6ec39a3dae1"
};

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function hashRealChapters() {
  const hashes = {};
  for (const [name, file] of Object.entries(realChapterPaths)) {
    hashes[name] = sha256(await fs.readFile(file));
  }
  return hashes;
}

async function makeRoot({ withExisting = false } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bookroom-import-"));
  await fs.mkdir(path.join(directory, "novels"), { recursive: true });
  if (withExisting) {
    await fs.cp(
      path.join(root, "novels", "gilded-fall"),
      path.join(directory, "novels", "gilded-fall"),
      { recursive: true }
    );
    await fs.writeFile(
      path.join(directory, "novels", "index.json"),
      `${JSON.stringify({
        novels: [{ slug: "gilded-fall", path: "novels/gilded-fall/book.json" }]
      }, null, 2)}\n`,
      "utf8"
    );
  }
  return directory;
}

function makeService(directory, options = {}) {
  const libraryStore = options.libraryStore || createLibraryStore(directory, 0);
  const service = createImporterService({
    rootDirectory: directory,
    libraryStore,
    config: options.config || { importAllowLocal: true },
    fetchImpl: options.fetchImpl || globalThis.fetch,
    allowPrivateHosts: options.allowPrivateHosts === true
  });
  return { service, libraryStore };
}

function file(name, content, type = "text/plain") {
  return {
    name,
    type,
    buffer: Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8")
  };
}

function escapePdfText(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function makePdf(lines) {
  const content = [
    "BT",
    "/F1 14 Tf",
    ...lines.flatMap((line, index) => [
      `1 0 0 1 72 ${720 - index * 24} Tm`,
      `(${escapePdfText(line)}) Tj`
    ]),
    "ET"
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

async function makeEpub() {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip");
  zip.file("META-INF/container.xml", `<?xml version="1.0"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);
  zip.file("OEBPS/content.opf", `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Storm Book</dc:title>
    <dc:creator>R. Vale</dc:creator>
    <dc:description>A story of weather and walls.</dc:description>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>
    <item id="two" href="two.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="one"/><itemref idref="two"/></spine>
</package>`);
  zip.file("OEBPS/nav.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml"><body><nav>
    <a href="one.xhtml">The First Gate</a>
    <a href="two.xhtml">The Second Gate</a>
  </nav></body></html>`);
  zip.file("OEBPS/one.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml"><body>
    <p>Rain walked along the wall and found every window open to the storm.</p>
    <p>Mara counted the bells and waited for the gate to answer her.</p>
  </body></html>`);
  zip.file("OEBPS/two.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml"><body>
    <p>By morning the courtyard was silver with water and quiet with snow.</p>
    <p>She crossed it without a lamp and left the old gate behind.</p>
  </body></html>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

async function makeDocx() {
  const zip = new JSZip();
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Chapter 2: A Room of Salt</w:t></w:r></w:p>
    <w:p><w:r><w:t>The room smelled of salt and old rope, and the window would not close.</w:t></w:r></w:p>
    <w:p><w:r><w:t>Ana set the lamp on the table and listened to the sea under the floor.</w:t></w:r></w:p>
  </w:body>
</w:document>`);
  zip.file("docProps/core.xml", `<?xml version="1.0"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
  xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>Docx Book</dc:title><dc:creator>M. Ink</dc:creator>
</cp:coreProperties>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

async function makeZip() {
  const zip = new JSZip();
  zip.file("Dune/chapter-02.txt", "Second chapter text waits beside the water and the pale stone stair.\n");
  zip.file("Dune/chapter-01.txt", "First chapter text begins at the gate before the morning bell rings.\n");
  return zip.generateAsync({ type: "nodebuffer" });
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

function close(server) {
  return new Promise(resolve => server.close(resolve));
}

async function startApp(directory, env = {}) {
  const config = loadConfig({
    QUERY_EXPANSION: "false",
    LOG_REQUESTS: "false",
    ...env
  });
  const libraryStore = createLibraryStore(directory, 0);
  const server = createServer({
    rootDirectory: directory,
    config,
    providers: buildProviders(config),
    libraryStore
  });
  const url = await listen(server);
  return { server, url, libraryStore, config };
}

test("Markdown import detects metadata, unusual headings, order, duplicates and missing numbers", async t => {
  const directory = await makeRoot();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const { service, libraryStore } = makeService(directory);

  const markdown = `---
title: The Lantern Coast
author: A. Writer
---
Chapter One — The Gate

Mara found the gate open and the road bright with rain.

Chapter Three: The Bell

The bell rang twice under the water and no one answered it.

Chapter Four: The Bell Again

The bell rang twice under the water and no one answered it.
`;
  const preview = await service.previewUploads({
    files: [file("lantern-coast.md", markdown, "text/markdown")],
    sourceType: "files"
  });

  assert.equal(preview.format, "text");
  assert.equal(preview.book.title, "The Lantern Coast");
  assert.equal(preview.book.author, "A. Writer");
  assert.deepEqual(preview.chapters.map(chapter => chapter.number), [1, 3, 4]);
  assert.deepEqual(preview.chapters.map(chapter => chapter.title), [
    "The Gate",
    "The Bell",
    "The Bell Again"
  ]);
  assert.equal(preview.summary.duplicateCount, 1);
  assert.equal(preview.chapters[2].duplicate, true);
  assert.equal(preview.chapters[2].includeDefault, false);
  assert.deepEqual(preview.summary.missingRanges, ["2"]);
  assert.equal(preview.summary.unidentifiedCount, 0);
  assert.match(preview.chapters[0].excerpt, /Mara found the gate open/);

  const result = await service.save({
    previewId: preview.previewId,
    book: {
      title: "The Lantern Coast",
      author: "A. Writer",
      slug: "lantern-coast",
      genre: "Fantasy",
      description: "A coast with a bell."
    },
    chapters: [
      { id: "chapter-1", include: true, number: 1, title: "The Gate" },
      { id: "chapter-2", include: true, number: 2, title: "The Bell" },
      { id: "chapter-3", include: false, number: 3, title: "The Bell Again" }
    ]
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.addedChapters.map(chapter => chapter.number), [1, 2]);
  assert.equal(result.libraryRefreshed, true);

  const book = JSON.parse(
    await fs.readFile(path.join(directory, "novels", "lantern-coast", "book.json"), "utf8")
  );
  assert.equal(book.title, "The Lantern Coast");
  assert.equal(book.author, "A. Writer");
  assert.equal(book.genre, "Fantasy");
  assert.deepEqual(book.chapters.map(chapter => chapter.number), [1, 2]);

  const firstFile = await fs.readFile(
    path.join(directory, "novels", "lantern-coast", book.chapters[0].file),
    "utf8"
  );
  assert.match(firstFile, /^# The Gate\n\nMara found the gate open and the road bright with rain\./);

  const library = await libraryStore.get();
  const imported = library.novelBySlug.get("lantern-coast");
  assert.ok(imported, "the saved novel should be available after the library refresh");
  assert.equal(imported.chapters.length, 2);
  assert.ok(
    imported.passageById.get("lantern-coast:ch:1:0")?.text.includes("Mara found the gate open"),
    "imported prose should be visible to retrieval and the assistant"
  );
  const hits = searchIndex(imported.index, ["bell under the water"], { limit: 3 });
  assert.ok(hits.length > 0, "imported chapter text should be searchable");
});

test("batch chapter files are sorted by filename number and preserve their text", async t => {
  const directory = await makeRoot();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const { service } = makeService(directory);

  const preview = await service.previewUploads({
    files: [
      file("10 - The Last Door.md", "The tenth room held a table and a single white cup.\n", "text/markdown"),
      file("2 - The First Door.md", "The second room held a chair turned toward the window.\n", "text/markdown"),
      file("01 - Before.md", "The opening room was empty except for a little grey dust.\n", "text/markdown")
    ],
    sourceType: "files"
  });

  assert.deepEqual(preview.chapters.map(chapter => chapter.number), [1, 2, 10]);
  assert.deepEqual(preview.chapters.map(chapter => chapter.title), [
    "Before",
    "The First Door",
    "The Last Door"
  ]);
  assert.ok(preview.warnings.some(message => /ordered by filename/.test(message)));
});

test("EPUB, PDF, DOCX and ZIP uploads produce previews with chapters", async t => {
  const directory = await makeRoot();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const { service } = makeService(directory);

  const epub = await service.previewUploads({
    files: [file("storm.epub", await makeEpub(), "application/epub+zip")],
    sourceType: "files"
  });
  assert.equal(epub.format, "epub");
  assert.equal(epub.book.title, "Storm Book");
  assert.equal(epub.book.author, "R. Vale");
  assert.deepEqual(epub.chapters.map(chapter => chapter.title), [
    "The First Gate",
    "The Second Gate"
  ]);
  assert.match(epub.chapters[0].excerpt, /Rain walked along the wall/);

  const pdf = await service.previewUploads({
    files: [file("quiet-room.pdf", makePdf([
      "Chapter 5: The Quiet Room",
      "The rain kept time on the tin roof while Mira counted every drop.",
      "By dawn the room was still and the lamp had burned down to a thread."
    ]), "application/pdf")],
    sourceType: "files"
  });
  assert.equal(pdf.format, "pdf");
  assert.equal(pdf.chapters.length, 1);
  assert.equal(pdf.chapters[0].number, 5);
  assert.match(pdf.chapters[0].title, /The Quiet Room/);
  assert.match(pdf.chapters[0].excerpt, /rain kept time/);

  const docx = await service.previewUploads({
    files: [file("salt.docx", await makeDocx(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")],
    sourceType: "files"
  });
  assert.equal(docx.format, "docx");
  assert.equal(docx.book.title, "Docx Book");
  assert.equal(docx.book.author, "M. Ink");
  assert.equal(docx.chapters[0].number, 2);
  assert.equal(docx.chapters[0].title, "A Room of Salt");
  assert.match(docx.chapters[0].excerpt, /smelled of salt and old rope/);

  const zip = await service.previewUploads({
    files: [file("dune.zip", await makeZip(), "application/zip")],
    sourceType: "files"
  });
  assert.equal(zip.format, "zip");
  assert.deepEqual(zip.chapters.map(chapter => chapter.number), [1, 2]);
  assert.match(zip.chapters[0].excerpt, /First chapter text begins/);
  assert.match(zip.chapters[1].excerpt, /Second chapter text waits/);
});

test("JSON and CSV reading-app exports are accepted through the export path", async t => {
  const directory = await makeRoot();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const { service } = makeService(directory);

  const jsonPreview = await service.previewUploads({
    files: [file("export.json", JSON.stringify({
      book: { title: "Export Novel", author: "E. Author" },
      chapters: [
        { number: 2, title: "Second Room", content: "The second room was warm and full of quiet clocks." },
        { number: 1, title: "First Room", content: "The first room was cold and the curtains had been drawn." }
      ]
    }), "application/json")],
    sourceType: "export"
  });
  assert.equal(jsonPreview.format, "json-export");
  assert.equal(jsonPreview.book.title, "Export Novel");
  assert.deepEqual(jsonPreview.chapters.map(chapter => chapter.number), [1, 2]);
  assert.deepEqual(jsonPreview.chapters.map(chapter => chapter.title), ["First Room", "Second Room"]);

  const csv = [
    "book_title,author,chapter_number,chapter_title,content",
    "\"CSV Novel\",\"C. Writer\",2,\"Second\",\"The second page was folded twice and left on the sill.\"",
    "\"CSV Novel\",\"C. Writer\",1,\"First\",\"The first page opened with a name in blue ink.\""
  ].join("\n");
  const csvPreview = await service.previewUploads({
    files: [file("export.csv", csv, "text/csv")],
    sourceType: "export"
  });
  assert.equal(csvPreview.format, "csv-export");
  assert.equal(csvPreview.book.title, "CSV Novel");
  assert.deepEqual(csvPreview.chapters.map(chapter => chapter.number), [1, 2]);
});

test("public web pages import, while paywalled pages are refused", async t => {
  const directory = await makeRoot();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const pages = {
    "/one": `<!doctype html><html><head>
      <meta property="og:novel:book_name" content="Web Book">
      <meta property="og:novel:author" content="W. Page">
      <meta property="og:novel:chapter_name" content="The Harbor">
      <meta property="og:title" content="The Harbor">
      </head><body><article>
      <p>The harbor opened below the hill and every boat was turned toward the light.</p>
      <p>Nell walked down the stone steps and did not stop until the water touched her shoes.</p>
      </article></body></html>`,
    "/two": `<!doctype html><html><head>
      <meta property="og:novel:book_name" content="Web Book">
      <meta property="og:novel:author" content="W. Page">
      <meta property="og:novel:chapter_name" content="The Tide">
      <meta property="og:title" content="The Tide">
      </head><body><article>
      <p>At low tide the old steps appeared again and the gulls stood on the rails.</p>
      <p>She counted seven stones and then the water took them back.</p>
      </article></body></html>`
  };
  const server = http.createServer((request, response) => {
    if (request.url === "/locked") {
      response.writeHead(402, { "content-type": "text/html" });
      response.end("<html><body>Subscribe to continue reading this chapter.</body></html>");
      return;
    }
    const body = pages[request.url];
    if (!body) {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("missing");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(body);
  });
  const upstream = await listen(server);
  t.after(() => close(server));

  const { service } = makeService(directory, { allowPrivateHosts: true });
  const preview = await service.previewWeb({
    urls: [`${upstream}/one`, `${upstream}/two`]
  });
  assert.equal(preview.provider, "public-web");
  assert.equal(preview.book.title, "Web Book");
  assert.equal(preview.book.author, "W. Page");
  assert.deepEqual(preview.chapters.map(chapter => chapter.title), ["The Harbor", "The Tide"]);
  assert.match(preview.chapters[0].excerpt, /harbor opened below the hill/);

  await assert.rejects(
    () => service.previewWeb({ urls: [`${upstream}/locked`] }),
    error => error.code === "page_payment" && /paywall/i.test(error.message)
  );
});

test("unsupported files and invalid exports fail with clear errors", async t => {
  const directory = await makeRoot();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const { service } = makeService(directory);

  await assert.rejects(
    () => service.previewUploads({ files: [file("book.rtf", "{\\rtf1 text}", "application/rtf")] }),
    error => error.code === "unsupported_file"
  );
  await assert.rejects(
    () => service.previewUploads({
      files: [file("broken.json", "{not json", "application/json")],
      sourceType: "export"
    }),
    error => error.code === "bad_export"
  );
  await assert.rejects(
    () => service.previewUploads({
      files: [file("empty.md", "   ", "text/markdown")],
      sourceType: "files"
    }),
    error => error.code === "empty_import"
  );
  await assert.rejects(
    () => service.previewWeb({
      urls: ["https://example.com/chapter"],
      providerId: "not-a-provider"
    }),
    error => error.code === "provider_unavailable"
  );
});

test("additional chapters save into a copied novel without changing existing prose", async t => {
  const directory = await makeRoot({ withExisting: true });
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const { service, libraryStore } = makeService(directory);
  const existingChapterFiles = {
    "whats-beyond-the-sky.md": path.join(directory, "novels", "gilded-fall", "chapters", "whats-beyond-the-sky.md"),
    "falling.md": path.join(directory, "novels", "gilded-fall", "chapters", "falling.md")
  };
  const before = {};
  for (const [name, filePath] of Object.entries(existingChapterFiles)) {
    before[name] = sha256(await fs.readFile(filePath));
  }

  const preview = await service.previewUploads({
    files: [file("03-after.txt", `Chapter 3: After the Fall

The road beyond the gate was bright and no one followed him into the morning.
`, "text/plain")],
    sourceType: "files",
    targetSlug: "gilded-fall"
  });
  const targets = await service.listLibrary();
  assert.ok(targets.novels.some(book => book.slug === "gilded-fall" && book.chapterCount === 2));
  assert.equal(preview.target.slug, "gilded-fall");
  assert.equal(preview.book.title, "Gilded Fall");
  assert.equal(preview.book.readOnly, true);
  assert.equal(preview.chapters[0].number, 3);

  const result = await service.save({
    previewId: preview.previewId,
    chapters: [{ id: "chapter-1", include: true, number: 3, title: "After the Fall" }]
  });
  assert.equal(result.target.slug, "gilded-fall");
  assert.equal(result.libraryRefreshed, true);

  for (const [name, filePath] of Object.entries(existingChapterFiles)) {
    assert.equal(sha256(await fs.readFile(filePath)), before[name], `${name} must stay byte-identical`);
  }

  const book = JSON.parse(
    await fs.readFile(path.join(directory, "novels", "gilded-fall", "book.json"), "utf8")
  );
  assert.deepEqual(book.chapters.map(chapter => chapter.number), [1, 2, 3]);
  assert.equal(book.chapters[2].title, "After the Fall");
  const added = await fs.readFile(
    path.join(directory, "novels", "gilded-fall", book.chapters[2].file),
    "utf8"
  );
  assert.match(added, /road beyond the gate was bright/);

  const library = await libraryStore.get();
  const novel = library.novelBySlug.get("gilded-fall");
  assert.equal(novel.chapters.length, 3);
  assert.ok(novel.passageById.get("gilded-fall:ch:1:0")?.text.includes("Jay laid on the rooftop"));
  assert.ok(
    [...novel.passageById.values()].some(passage => passage.text.includes("road beyond the gate")),
    "the appended chapter should be available to retrieval"
  );
  assert.equal(library.stats.chapters, 3);
});

test("import API previews and saves multipart uploads and enforces the token", async t => {
  const directory = await makeRoot();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const app = await startApp(directory);
  t.after(() => close(app.server));

  const providers = await fetch(`${app.url}/api/import/providers`).then(response => response.json());
  assert.equal(providers.available, true);
  assert.equal(providers.auth, "local-only");
  assert.ok(providers.formats.some(format => format.id === "epub"));
  assert.ok(providers.readingAppProviders.some(provider => provider.available === false));

  const form = new FormData();
  form.set("sourceType", "files");
  form.set("targetSlug", "");
  form.append(
    "files",
    new Blob([`---\ntitle: API Book\nauthor: A. Server\n---\n# Chapter 1: Arrival\n\nThe train arrived under a white sky and the platform was empty.\n`], {
      type: "text/markdown"
    }),
    "api-book.md"
  );
  const previewResponse = await fetch(`${app.url}/api/import/preview`, {
    method: "POST",
    body: form
  });
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.equal(preview.book.title, "API Book");
  assert.equal(preview.chapters[0].number, 1);
  assert.match(preview.chapters[0].excerpt, /train arrived/);

  const saveResponse = await fetch(`${app.url}/api/import/save`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      previewId: preview.previewId,
      book: { title: "API Book", author: "A. Server", slug: "api-book" },
      chapters: [{ id: preview.chapters[0].id, include: true, number: 1, title: "Arrival" }]
    })
  });
  assert.equal(saveResponse.status, 200);
  const saved = await saveResponse.json();
  assert.equal(saved.novel.slug, "api-book");
  assert.equal(saved.libraryRefreshed, true);

  const library = await app.libraryStore.get();
  assert.ok(library.novelBySlug.get("api-book"));

  const targetsResponse = await fetch(`${app.url}/api/import/library`);
  assert.equal(targetsResponse.status, 200);
  const targets = await targetsResponse.json();
  assert.ok(targets.novels.some(book => book.slug === "api-book" && book.chapterCount === 1));

  const tokenRoot = await makeRoot();
  t.after(() => fs.rm(tokenRoot, { recursive: true, force: true }));
  const tokenApp = await startApp(tokenRoot, { IMPORT_TOKEN: "test-import-token" });
  t.after(() => close(tokenApp.server));
  const tokenProviders = await fetch(`${tokenApp.url}/api/import/providers`).then(response => response.json());
  assert.equal(tokenProviders.requiresToken, true);
  assert.equal(tokenProviders.auth, "token");

  const deniedForm = new FormData();
  deniedForm.set("sourceType", "files");
  deniedForm.append("files", new Blob(["Some chapter text for the token test."]), "token.txt");
  const denied = await fetch(`${tokenApp.url}/api/import/preview`, {
    method: "POST",
    body: deniedForm
  });
  assert.equal(denied.status, 401);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.error.code, "import_token_required");

  const allowedForm = new FormData();
  allowedForm.set("sourceType", "files");
  allowedForm.append("files", new Blob(["Some chapter text for the token test."]), "token.txt");
  const allowed = await fetch(`${tokenApp.url}/api/import/preview`, {
    method: "POST",
    headers: { "x-import-token": "test-import-token" },
    body: allowedForm
  });
  assert.equal(allowed.status, 200);
  const allowedPreview = await allowed.json();
  assert.equal(allowedPreview.chapters.length, 1);
});

test("the real Gilded Fall chapter files are still byte-identical", async () => {
  const hashes = await hashRealChapters();
  assert.deepEqual(hashes, expectedHashes);
});
