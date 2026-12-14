import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

import { createLibraryStore, createServer } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import { buildProviders } from "../server/providers/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const CHAPTER_ONE = {
  title: "What's Beyond the Sky?",
  paragraphs: 91,
  first: "Jay laid on the rooftop, watching the clouds drift.",
  last: "Then he turned toward the light and did not look back."
};
const CHAPTER_TWO = {
  title: "falling",
  paragraphs: 67
};

async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    "playwright"
  ].filter(Boolean);
  let lastError;
  for (const candidate of candidates) {
    try {
      return await import(candidate);
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    "Playwright is not installed. Run `npm install --save-dev playwright`, " +
    "install its Chromium browser, or set PLAYWRIGHT_MODULE. " +
    `Last error: ${lastError?.message}`
  );
}

let server;
let browser;
let base;
let context;

before(async () => {
  const config = loadConfig({
    QUERY_EXPANSION: "false",
    LOG_REQUESTS: "false"
  });
  server = createServer({
    rootDirectory: root,
    config,
    providers: buildProviders(config),
    libraryStore: createLibraryStore(root, 60_000)
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;

  const { chromium } = await loadPlaywright();
  browser = await chromium.launch({
    headless: true,
    args: process.env.CI ? ["--no-sandbox"] : []
  });
});

after(async () => {
  await context?.close();
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

async function newPage(viewport = { width: 1280, height: 900 }) {
  context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  return { page, errors };
}

async function noHorizontalOverflow(page) {
  const overflow = await page.evaluate(() =>
    Math.max(
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
      document.body.scrollWidth - document.body.clientWidth
    )
  );
  assert.ok(overflow <= 1, `page should not scroll horizontally (overflow ${overflow}px)`);
}

test("library, book details, chapter loading, and chapter navigation use real files", async () => {
  const { page, errors } = await newPage();

  await page.route("**/novels/gilded-fall/chapters/*.md", async route => {
    await new Promise(resolve => setTimeout(resolve, 350));
    await route.continue();
  });

  await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() =>
    document.querySelector("#library-summary")?.textContent.includes("2 chapters available")
  );
  assert.equal(await page.locator(".book-card h2").textContent(), "Gilded Fall");
  await noHorizontalOverflow(page);

  await page.locator(".book-card-link").click();
  await page.waitForSelector("#book-title");
  assert.equal(await page.locator("#book-title").textContent(), "Gilded Fall");
  assert.equal(await page.locator(".chapters-section .chapter-row").count(), 2);
  assert.equal(
    await page.locator(".chapters-section .chapter-title").first().textContent(),
    CHAPTER_ONE.title
  );

  await page.locator(".chapters-section .chapter-row").first().click();
  await page.locator("#chapter-loading").waitFor({ state: "visible" });
  await page.locator("#chapter-article").waitFor({ state: "visible" });
  assert.equal(await page.locator("#chapter-title").textContent(), CHAPTER_ONE.title);
  assert.equal(
    await page.locator('#chapter-content [data-paragraph="0"]').textContent(),
    CHAPTER_ONE.first
  );
  assert.equal(
    await page.locator(`#chapter-content [data-paragraph="${CHAPTER_ONE.paragraphs - 1}"]`).textContent(),
    CHAPTER_ONE.last
  );
  assert.equal(await page.locator("#chapter-content [data-paragraph]").count(), CHAPTER_ONE.paragraphs);

  await page.locator("#next-chapter").click();
  await page.waitForFunction(() =>
    new URL(location.href).searchParams.get("chapter") === "2"
  );
  await page.locator("#chapter-article").waitFor({ state: "visible" });
  assert.equal(await page.locator("#chapter-title").textContent(), CHAPTER_TWO.title);
  assert.equal(await page.locator("#chapter-content [data-paragraph]").count(), CHAPTER_TWO.paragraphs);
  assert.equal(await page.locator("#next-chapter").getAttribute("aria-disabled"), "true");

  await page.locator("#previous-chapter").click();
  await page.waitForFunction(() =>
    new URL(location.href).searchParams.get("chapter") === "1"
  );
  assert.equal(await page.locator("#chapter-title").textContent(), CHAPTER_ONE.title);

  assert.deepEqual(errors, []);
  await context.close();
});

test("reading settings, theme, chapter list, citation highlight, and progress resume work", async () => {
  const { page, errors } = await newPage();
  const reader = `${base}/reader.html?novel=gilded-fall&chapter=1`;

  await page.goto(reader);
  await page.locator("#chapter-article").waitFor({ state: "visible" });

  await page.locator("#settings-toggle").click();
  await page.locator("#settings-dialog").waitFor({ state: "visible" });
  await page.$eval("#font-size", element => {
    element.value = "23";
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.locator('[data-line-height="2"]').click();
  assert.equal(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--reader-size").trim()
    ),
    "23px"
  );
  assert.equal(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--reader-line").trim()
    ),
    "2"
  );

  await page.locator('[data-theme-choice="dark"]').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.notEqual(background, "rgb(255, 255, 255)");

  await page.locator("#settings-dialog [data-close-dialog]").click();
  await page.locator("#chapters-toggle").click();
  await page.locator("#chapters-dialog").waitFor({ state: "visible" });
  assert.equal(await page.locator("#chapter-list-dialog .chapter-list-link").count(), 2);
  await page.locator("#chapters-dialog [data-close-dialog]").click();

  const jumped = await page.evaluate(() =>
    window.BookroomReader.jumpToCitation({
      novel: "gilded-fall",
      chapterNumber: 2,
      paragraphIndex: 5
    })
  );
  assert.equal(jumped, true);
  await page.waitForFunction(() =>
    new URL(location.href).searchParams.get("chapter") === "2"
  );
  await page.waitForSelector('#chapter-content [data-paragraph="5"].is-cited');

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight * 0.55));
  await page.waitForFunction(() =>
    Object.keys(localStorage).some(key => key.startsWith("bookroom.progress.v2."))
  );

  await page.goto(`${base}/book.html?novel=gilded-fall`);
  await page.waitForSelector("#continue-reading");
  const continueHref = await page.locator("#continue-reading").getAttribute("href");
  assert.match(continueHref, /chapter=2/);
  assert.match(continueHref, /resume=1/);

  await page.locator("#continue-reading").click();
  await page.locator("#chapter-article").waitFor({ state: "visible" });
  const scrollY = await page.evaluate(() => window.scrollY);
  assert.ok(scrollY > 100, `resumed reading should restore a scrolled position (got ${scrollY})`);

  assert.deepEqual(errors, []);
  await context.close();
});

test("assistant opens with the required greeting and reports missing infrastructure honestly", async () => {
  const { page, errors } = await newPage();

  await page.goto(`${base}/book.html?novel=gilded-fall`);
  await page.waitForSelector("#assistant-toggle");

  const panel = page.locator("#assistant-panel");
  assert.equal(await panel.getAttribute("aria-hidden"), "true");
  await page.locator("#assistant-toggle").click();
  await panel.waitFor({ state: "visible" });
  assert.equal(await panel.getAttribute("aria-hidden"), "false");
  assert.ok(await panel.evaluate(node => node.classList.contains("is-open")));
  assert.equal(
    await page.locator(".message-welcome > p").first().textContent(),
    "What may I help you with?"
  );

  await page.waitForFunction(() => {
    const note = document.querySelector("#assistant-system-note");
    return note && !note.hidden && /No AI provider is configured/.test(note.textContent);
  });

  await page.locator("#assistant-input").fill("Who is responsible for his death?");
  await page.locator("#assistant-send").click();
  await page.locator(".message-error").waitFor({ state: "visible" });
  assert.match(await page.locator(".message-error").textContent(), /No AI provider is configured/);
  assert.ok(await panel.evaluate(node => node.classList.contains("is-open")));

  await page.locator("#assistant-close").click();
  await page.waitForFunction(() => {
    const node = document.querySelector("#assistant-panel");
    return node?.getAttribute("aria-hidden") === "true" && !node.classList.contains("is-open");
  });
  await page.waitForFunction(() => document.querySelector("#assistant-panel")?.inert === true);

  assert.deepEqual(errors, []);
  await context.close();
});

test("phone and tablet layouts keep pages and the assistant inside the viewport", async () => {
  const { page, errors } = await newPage({ width: 390, height: 844 });

  await page.goto(`${base}/`);
  await page.waitForSelector(".book-card");
  await noHorizontalOverflow(page);

  await page.goto(`${base}/reader.html?novel=gilded-fall&chapter=1`);
  await page.locator("#chapter-article").waitFor({ state: "visible" });
  await noHorizontalOverflow(page);
  assert.ok(await page.locator("#settings-toggle").isVisible());
  assert.ok(await page.locator("#chapters-toggle").isVisible());

  await page.locator("#assistant-toggle").click();
  await page.waitForSelector("#assistant-panel.is-open");
  const box = await page.locator("#assistant-panel").boundingBox();
  assert.ok(box);
  assert.ok(box.x >= -1 && box.x + box.width <= 391, "assistant should fit the viewport width");
  assert.ok(box.y >= 0 && box.y + box.height <= 845, "assistant should fit the viewport height");
  assert.ok(box.height < 844, "assistant should be a compact panel, not a full-screen page");
  assert.ok(await page.locator("#assistant-input").isVisible());
  await noHorizontalOverflow(page);

  await page.setViewportSize({ width: 768, height: 1024 });
  await page.waitForTimeout(250);
  await noHorizontalOverflow(page);
  const tabletBox = await page.locator("#assistant-panel").boundingBox();
  assert.ok(tabletBox);
  assert.ok(tabletBox.x >= -1 && tabletBox.x + tabletBox.width <= 769, "tablet assistant should fit the viewport width");
  assert.ok(tabletBox.y >= 0 && tabletBox.y + tabletBox.height <= 1025, "tablet assistant should fit the viewport height");
  assert.ok(tabletBox.height < 1024, "tablet assistant should stay a compact sheet");

  await page.locator("#assistant-close").click();
  await page.waitForFunction(() => {
    const node = document.querySelector("#assistant-panel");
    return node?.getAttribute("aria-hidden") === "true" && !node.classList.contains("is-open");
  });
  await page.goto(`${base}/`);
  await page.waitForSelector(".book-card");
  await noHorizontalOverflow(page);
  await page.goto(`${base}/book.html?novel=gilded-fall`);
  await page.waitForSelector("#book-title");
  await noHorizontalOverflow(page);

  assert.deepEqual(errors, []);
  await context.close();
});

test("missing chapters show a recoverable error instead of an empty reader", async () => {
  const { page, errors } = await newPage();

  await page.goto(`${base}/reader.html?novel=gilded-fall&chapter=99`);
  await page.locator("#chapter-error").waitFor({ state: "visible" });
  assert.equal(
    await page.locator("#chapter-error-title").textContent(),
    "This chapter could not be found."
  );
  assert.ok(await page.locator("#chapter-error-retry").isVisible());
  assert.ok(await page.locator("#chapter-error-back").isVisible());

  assert.deepEqual(errors, []);
  await context.close();
});

test("library favorites, reader search, saved passages, notes, bookmarks, and stats persist", async () => {
  const { page, errors } = await newPage();
  const reader = `${base}/reader.html?novel=gilded-fall&chapter=1`;

  await page.goto(`${base}/book.html?novel=gilded-fall`);
  await page.waitForSelector("[data-detail-favorite]");
  await page.locator("[data-detail-favorite]").click();
  await page.waitForFunction(() =>
    document.querySelector("[data-detail-favorite]")?.getAttribute("aria-pressed") === "true"
  );

  await page.goto(`${base}/`);
  await page.waitForSelector(".book-card");
  await page.locator('[data-library-filter="favorites"]').click();
  assert.equal(await page.locator(".book-card").count(), 1);
  assert.ok(await page.locator(".book-card .favorite-button.is-favorite").count());
  await page.locator('[data-library-filter="all"]').click();

  await page.goto(reader);
  await page.locator("#chapter-article").waitFor({ state: "visible" });

  await page.evaluate(() => {
    const paragraph = document.querySelector('[data-paragraph="0"]');
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await page.locator("#selection-toolbar").waitFor({ state: "visible" });
  await page.locator("#save-selection").click();
  await page.waitForSelector("#chapter-content mark.saved-passage");

  await page.locator("#notebook-toggle").click();
  await page.locator("#notebook-dialog").waitFor({ state: "visible" });
  await page.locator("#chapter-note").fill("A private note about this chapter.");
  await page.locator('[data-notebook-tab="saved"]').click();
  assert.equal(await page.locator("#saved-list .saved-item").count(), 1);
  assert.match(await page.locator("#saved-list .saved-text").textContent(), /Jay laid on the rooftop/);

  await page.locator("#bookmark-current").click();
  await page.locator('[data-notebook-tab="bookmarks"]').click();
  assert.equal(await page.locator("#bookmark-list .bookmark-item").count(), 1);

  await page.locator('[data-notebook-tab="characters"]').click();
  await page.locator("#character-name").fill("Jay");
  await page.locator("#character-note").fill("Reader note, not a canon profile.");
  await page.locator("#character-form button[type=submit]").click();
  assert.equal(await page.locator("#character-list .character-item").count(), 1);
  await page.locator("#notebook-dialog [data-tool-close]").click();

  await page.reload();
  await page.locator("#chapter-article").waitFor({ state: "visible" });
  await page.waitForSelector("#chapter-content mark.saved-passage");
  await page.locator("#notebook-toggle").click();
  await page.locator('[data-notebook-tab="notes"]').click();
  assert.equal(await page.locator("#chapter-note").inputValue(), "A private note about this chapter.");
  await page.locator('[data-notebook-tab="bookmarks"]').click();
  assert.equal(await page.locator("#bookmark-list .bookmark-item").count(), 1);
  await page.locator('[data-notebook-tab="characters"]').click();
  assert.equal(await page.locator("#character-list .character-item").count(), 1);
  await page.locator("#notebook-dialog [data-tool-close]").click();

  await page.locator("#search-toggle").click();
  await page.locator("#search-dialog").waitFor({ state: "visible" });
  await page.locator("#novel-search").fill("rooftop");
  await page.waitForFunction(() =>
    document.querySelectorAll("#search-results .search-result").length > 0
  );
  assert.match(await page.locator("#search-status").textContent(), /match/);
  assert.ok(await page.locator("#search-clear").isVisible());
  await page.locator("#search-clear").click();
  assert.equal(await page.locator("#novel-search").inputValue(), "");
  const resultChapter = await page.locator("#search-results .search-result").first()
    .getAttribute("data-jump-chapter");
  assert.ok(Number(resultChapter) >= 1);

  await page.locator("#search-dialog [data-tool-close]").click();
  await page.locator("#search-toggle").click();
  await page.locator("#novel-search").fill("zzzznotaword");
  await page.waitForFunction(() =>
    /No matches/.test(document.querySelector("#search-status")?.textContent || "")
  );
  assert.equal(await page.locator("#search-results .search-result").count(), 0);
  await page.locator("#search-dialog [data-tool-close]").click();

  await page.goto(`${base}/`);
  await page.waitForSelector(".book-card");
  await page.waitForFunction(() => {
    const stats = document.querySelector("#library-stats");
    return stats && !stats.hidden;
  });
  assert.ok(await page.locator("#activity-list .activity-row").count());

  assert.deepEqual(errors, []);
  await context.close();
});

test("assistant settings expose spoiler protection without claiming a provider", async () => {
  const { page, errors } = await newPage();
  await page.goto(`${base}/reader.html?novel=gilded-fall&chapter=1`);
  await page.locator("#chapter-article").waitFor({ state: "visible" });
  await page.locator("#assistant-toggle").click();
  await page.waitForSelector("#assistant-panel.is-open");
  await page.locator("#assistant-settings-toggle").click();
  const spoiler = page.locator("#assistant-spoiler");
  assert.ok(await spoiler.isVisible());
  assert.equal(await spoiler.isChecked(), true);
  assert.match(await page.locator("#assistant-system-note").textContent(), /No AI provider/);
  await page.waitForTimeout(300);
  const panelBox = await page.locator("#assistant-panel").boundingBox();
  const readingBox = await page.locator(".reading-area").boundingBox();
  assert.ok(panelBox && readingBox);
  assert.ok(
    readingBox.x + readingBox.width <= panelBox.x + 1,
    "desktop assistant should not cover the reading column"
  );
  assert.deepEqual(errors, []);
  await context.close();
});

test("importer previews and saves a novel at tablet width", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bookroom-import-e2e-"));
  await fs.mkdir(path.join(directory, "novels"), { recursive: true });
  for (const name of ["import.html", "favicon.svg"]) {
    await fs.cp(path.join(root, name), path.join(directory, name), { recursive: true });
  }
  await fs.cp(path.join(root, "assets"), path.join(directory, "assets"), { recursive: true });
  await fs.copyFile(
    path.join(root, "novels", "index.json"),
    path.join(directory, "novels", "index.json")
  );
  await fs.cp(
    path.join(root, "novels", "gilded-fall"),
    path.join(directory, "novels", "gilded-fall"),
    { recursive: true }
  );

  const config = loadConfig({ QUERY_EXPANSION: "false", LOG_REQUESTS: "false" });
  const importServer = createServer({
    rootDirectory: directory,
    config,
    providers: buildProviders(config),
    libraryStore: createLibraryStore(directory, 0)
  });
  importServer.listen(0, "127.0.0.1");
  await once(importServer, "listening");
  const importBase = `http://127.0.0.1:${importServer.address().port}`;

  let importPage;
  try {
    const { page, errors } = await newPage({ width: 820, height: 1180 });
    importPage = page;
    await page.goto(`${importBase}/import.html`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() =>
      document.querySelector("#import-server-state")?.dataset.state === "ready"
    );
    await page.waitForFunction(() =>
      !document.querySelector("#import-preview-button")?.disabled
    );

    await page.locator("#import-files").setInputFiles({
      name: "importer-ui-book.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(`---
title: Importer UI Book
author: UI Author
---
# Chapter 1: First Light

The morning came through the shutters and found the table set for two.

# Chapter 2: Second Light

By noon the street was warm and the door stood open to the square.
`)
    });
    assert.equal(await page.locator("#import-file-list li").count(), 1);
    await noHorizontalOverflow(page);

    await page.locator("#import-preview-button").click();
    await page.locator("#import-preview").waitFor({ state: "visible" });
    assert.equal(await page.locator("#preview-title").inputValue(), "Importer UI Book");
    assert.equal(await page.locator("#preview-author").inputValue(), "UI Author");
    assert.equal(await page.locator("#preview-chapters .preview-chapter").count(), 2);
    assert.equal(await page.locator("#preview-chapters .preview-chapter").first().getAttribute("data-chapter-row"), "chapter-1");
    assert.equal(
      await page.locator("#preview-chapters .preview-chapter-title").first().inputValue(),
      "First Light"
    );
    assert.equal(
      await page.locator("#preview-chapters .preview-chapter-title").nth(1).inputValue(),
      "Second Light"
    );
    await noHorizontalOverflow(page);

    await page.locator("#import-save-button").click();
    await page.locator("#import-success").waitFor({ state: "visible" });
    assert.match(await page.locator("#success-summary").textContent(), /2 chapters saved/);
    await noHorizontalOverflow(page);

    const book = JSON.parse(
      await fs.readFile(path.join(directory, "novels", "importer-ui-book", "book.json"), "utf8")
    );
    assert.equal(book.title, "Importer UI Book");
    assert.equal(book.author, "UI Author");
    assert.equal(book.chapters.length, 2);
    const first = await fs.readFile(
      path.join(directory, "novels", "importer-ui-book", book.chapters[0].file),
      "utf8"
    );
    assert.match(first, /morning came through the shutters/);
    const index = JSON.parse(
      await fs.readFile(path.join(directory, "novels", "index.json"), "utf8")
    );
    assert.ok(index.novels.some(entry => entry.slug === "importer-ui-book"));
    assert.deepEqual(errors, []);
  } finally {
    await importPage?.context().close().catch(() => {});
    importServer.closeAllConnections?.();
    await new Promise(resolve => importServer.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("importer is disabled and honest when no writable server answers", async () => {
  const { page, errors } = await newPage({ width: 820, height: 1180 });
  await page.route("**/api/import/providers", route =>
    route.fulfill({
      status: 404,
      contentType: "text/html",
      body: "<!doctype html><title>Not found</title>"
    })
  );
  await page.goto(`${base}/import.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() =>
    document.querySelector("#import-server-state")?.dataset.state === "offline"
  );
  assert.match(
    await page.locator("#import-server-state").textContent(),
    /No writable import server answered here/
  );
  assert.equal(await page.locator("#import-preview-button").isDisabled(), true);
  assert.equal(await page.locator("#import-preview").isHidden(), true);
  await noHorizontalOverflow(page);
  assert.deepEqual(errors, []);
});
