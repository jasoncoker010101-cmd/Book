import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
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

test("mobile layout keeps the reader and compact assistant inside the viewport", async () => {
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
