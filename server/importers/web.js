import dns from "node:dns/promises";
import net from "node:net";

import { ImportError } from "./detect.js";
import { extractHtmlDocument } from "./html.js";

const PRIVATE_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.google",
  "instance-data"
]);

function ipv4Bytes(address) {
  const parts = String(address).split(".").map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return parts;
}

function isPrivateIpv4(address) {
  const bytes = ipv4Bytes(address);
  if (!bytes) return false;
  const [a, b] = bytes;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function expandIpv6(address) {
  const lower = String(address).toLowerCase().split("%")[0];
  if (!lower.includes("::")) return lower.split(":");
  const [left, right] = lower.split("::");
  const leftParts = left ? left.split(":") : [];
  const rightParts = right ? right.split(":") : [];
  const zeros = new Array(8 - leftParts.length - rightParts.length).fill("0");
  return [...leftParts, ...zeros, ...rightParts];
}

function isPrivateIpv6(address) {
  const lower = String(address).toLowerCase().split("%")[0];
  if (lower === "::1" || lower === "::") return true;
  if (lower.startsWith("::ffff:")) {
    return isPrivateIpv4(lower.slice("::ffff:".length));
  }
  const groups = expandIpv6(lower);
  const first = Number.parseInt(groups[0] || "0", 16);
  const second = Number.parseInt(groups[1] || "0", 16);
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if (first === 0x2001 && second === 0x0db8) return true;
  return false;
}

export function isPrivateAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) return isPrivateIpv6(address);
  return false;
}

export function parsePublicUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    throw new ImportError("Enter a complete http:// or https:// web address.", {
      status: 400,
      code: "bad_url"
    });
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new ImportError("Only public http:// and https:// pages can be imported.", {
      status: 400,
      code: "bad_url"
    });
  }
  if (url.username || url.password) {
    throw new ImportError("Web addresses with embedded usernames or passwords are not accepted.", {
      status: 400,
      code: "bad_url"
    });
  }
  if (!url.hostname || PRIVATE_HOSTNAMES.has(url.hostname.toLowerCase())) {
    throw new ImportError("That address points to a private or local host.", {
      status: 400,
      code: "private_url"
    });
  }
  url.hash = "";
  return url;
}

async function assertPublicHost(url, { allowPrivateHosts }) {
  if (allowPrivateHosts) return;
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isPrivateAddress(hostname)) {
    throw new ImportError("That address points to a private or local network.", {
      status: 400,
      code: "private_url"
    });
  }
  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new ImportError(`The website host “${hostname}” could not be resolved.`, {
      status: 400,
      code: "dns_failed"
    });
  }
  if (!addresses.length || addresses.some(entry => isPrivateAddress(entry.address))) {
    throw new ImportError("That address resolves to a private or local network.", {
      status: 400,
      code: "private_url"
    });
  }
}

function decodeBuffer(buffer, contentType) {
  const charset = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType || "")?.[1];
  try {
    return new TextDecoder(charset || "utf-8", { fatal: false }).decode(buffer);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  }
}

async function responseText(response, maxBytes) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ImportError("That page is larger than the import limit.", {
      status: 413,
      code: "page_too_large"
    });
  }

  if (!response.body || typeof response.body.getReader !== "function") {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      throw new ImportError("That page is larger than the import limit.", {
        status: 413,
        code: "page_too_large"
      });
    }
    return { buffer, contentType: response.headers.get("content-type") || "" };
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ImportError("That page is larger than the import limit.", {
          status: 413,
          code: "page_too_large"
        });
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return {
    buffer: Buffer.concat(chunks),
    contentType: response.headers.get("content-type") || ""
  };
}

async function fetchPage(rawUrl, options) {
  let url = parsePublicUrl(rawUrl);
  for (let redirect = 0; redirect <= 5; redirect += 1) {
    await assertPublicHost(url, options);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    let response;
    try {
      response = await options.fetchImpl(url.href, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          accept: "text/html,application/xhtml+xml,text/plain;q=0.8,text/markdown;q=0.7",
          "user-agent": "BookroomImporter/1.0 (manual import requested by a reader)"
        }
      });
    } catch (error) {
      if (error?.name === "AbortError") {
        throw new ImportError(`The page at ${url.hostname} took too long to respond.`, {
          status: 504,
          code: "page_timeout"
        });
      }
      throw new ImportError(`The page at ${url.hostname} could not be reached.`, {
        status: 502,
        code: "page_failed"
      });
    } finally {
      clearTimeout(timer);
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location || redirect === 5) {
        throw new ImportError("That page redirected too many times.", {
          status: 400,
          code: "redirect_loop"
        });
      }
      url = new URL(location, url);
      url = parsePublicUrl(url.href);
      continue;
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new ImportError(
          "That page requires sign-in or permission. Use an authorized export instead; this importer does not bypass accounts or paywalls.",
          { status: 403, code: "page_forbidden" }
        );
      }
      if (response.status === 402) {
        throw new ImportError(
          "That page is behind a payment requirement. This importer does not bypass paywalls.",
          { status: 403, code: "page_payment" }
        );
      }
      throw new ImportError(`That page returned HTTP ${response.status}.`, {
        status: 400,
        code: "page_status"
      });
    }

    const { buffer, contentType } = await responseText(response, options.maxBytes);
    return { url, buffer, contentType };
  }
  throw new ImportError("That page redirected too many times.", {
    status: 400,
    code: "redirect_loop"
  });
}

function textLooksEmpty(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim().length < 40;
}

export async function importWebPages(
  urls,
  {
    fetchImpl = globalThis.fetch,
    allowPrivateHosts = false,
    timeoutMs = 20_000,
    maxBytes = 8 * 1024 * 1024,
    maxUrls = 250
  } = {}
) {
  const cleaned = (Array.isArray(urls) ? urls : String(urls ?? "").split(/\s+/))
    .map(value => String(value ?? "").trim())
    .filter(Boolean);
  if (!cleaned.length) {
    throw new ImportError("Enter at least one public web address.", {
      status: 400,
      code: "no_urls"
    });
  }
  if (cleaned.length > maxUrls) {
    throw new ImportError(`Enter no more than ${maxUrls} web addresses at once.`, {
      status: 413,
      code: "too_many_urls"
    });
  }
  if (typeof fetchImpl !== "function") {
    throw new ImportError("The importer does not have a network client available.", {
      status: 500,
      code: "no_fetch"
    });
  }

  const documents = [];
  let bookTitle = "";
  let author = "";
  const warnings = new Set([
    "Public web pages only. Sign-in, paywalls, DRM and JavaScript-only content are not bypassed."
  ]);
  const forceSingleChapter = cleaned.length > 1;
  if (forceSingleChapter) {
    warnings.add("Each web address is treated as one chapter when several are supplied.");
  }

  for (const rawUrl of cleaned) {
    const page = await fetchPage(rawUrl, {
      fetchImpl,
      allowPrivateHosts,
      timeoutMs,
      maxBytes
    });
    const type = page.contentType.toLowerCase();
    let text = "";
    let titleHint = "";
    if (type.includes("html") || type.includes("xhtml") || !type) {
      const extracted = extractHtmlDocument(decodeBuffer(page.buffer, page.contentType));
      text = extracted.text;
      titleHint = extracted.chapterTitle || extracted.pageTitle;
      bookTitle ||= extracted.bookTitle;
      author ||= extracted.author;
      if (!bookTitle && cleaned.length === 1) bookTitle = extracted.pageTitle;
      if (textLooksEmpty(text)) {
        throw new ImportError(
          `No readable article text was found at ${page.url.hostname}. The page may require JavaScript, sign-in or an export.`,
          { status: 400, code: "empty_page" }
        );
      }
    } else if (
      type.includes("text/plain") ||
      type.includes("markdown") ||
      type.startsWith("text/")
    ) {
      text = decodeBuffer(page.buffer, page.contentType);
      const firstLine = text.split(/\r?\n/).find(line => line.trim()) || "";
      titleHint = firstLine.replace(/^#+\s*/, "").trim().slice(0, 180);
      if (textLooksEmpty(text)) {
        throw new ImportError(`No readable text was found at ${page.url.hostname}.`, {
          status: 400,
          code: "empty_page"
        });
      }
    } else {
      throw new ImportError(
        `That address returned ${type || "an unknown content type"}. Only HTML and plain-text pages are supported.`,
        { status: 400, code: "unsupported_page" }
      );
    }

    documents.push({
      name: page.url.href,
      text,
      titleHint,
      forceSingleChapter,
      numberHint: null
    });
  }

  return {
    format: "public-web",
    provider: "public-web",
    documents,
    metadata: { title: bookTitle, author, description: "" },
    warnings: [...warnings]
  };
}
