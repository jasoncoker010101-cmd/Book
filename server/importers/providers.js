import { ImportError } from "./detect.js";
import { importWebPages } from "./web.js";

/**
 * Web import providers. A provider owns the descriptor shown to the browser and
 * one `run(urls)` function. A future site-specific or authorized API provider
 * can be added here without changing the preview or save code.
 */
export const WEB_PROVIDER_DEFINITIONS = [
  {
    id: "public-web",
    label: "Public HTML or plain-text page",
    kind: "public-web",
    available: true,
    notes:
      "Server-rendered public pages only. Each address can be one chapter. Sign-in, paywalls, DRM and JavaScript-only pages are not bypassed."
  }
];

/**
 * Reading-app providers. The supplied-export path is generic and works today.
 * Account APIs stay unavailable until an authorized integration and its server
 * credentials exist; a descriptor alone is not treated as a working connection.
 */
export const READING_APP_PROVIDER_DEFINITIONS = [
  {
    id: "reading-app-export",
    label: "User-supplied JSON or CSV export",
    kind: "file-export",
    available: true,
    notes: "Chapters are read from the export file you provide."
  },
  {
    id: "official-reading-app-api",
    label: "Reading-app account connection",
    kind: "authorized-api",
    available: false,
    notes:
      "No official reading-app API or OAuth integration is configured. Each app needs its own authorized integration; until then, export JSON/CSV from the app."
  }
];

function publicDescriptor(definition) {
  return {
    id: definition.id,
    label: definition.label,
    available: definition.available,
    notes: definition.notes
  };
}

export function webProviderDescriptors() {
  return WEB_PROVIDER_DEFINITIONS.map(publicDescriptor);
}

export function readingAppProviderDescriptors() {
  return READING_APP_PROVIDER_DEFINITIONS.map(publicDescriptor);
}

export function createWebProviderRegistry({
  fetchImpl,
  allowPrivateHosts = false,
  maxBytes,
  maxUrls,
  timeoutMs = 20_000
} = {}) {
  const registry = new Map();
  for (const definition of WEB_PROVIDER_DEFINITIONS) {
    if (definition.kind !== "public-web") continue;
    registry.set(definition.id, {
      descriptor: publicDescriptor(definition),
      run: urls =>
        importWebPages(urls, {
          fetchImpl,
          allowPrivateHosts,
          maxBytes,
          maxUrls,
          timeoutMs
        })
    });
  }
  return registry;
}

export function requireWebProvider(registry, providerId = "public-web") {
  const provider = registry.get(String(providerId || "public-web"));
  if (!provider) {
    throw new ImportError(
      `The web import provider “${providerId}” is not available on this server.`,
      { status: 400, code: "provider_unavailable" }
    );
  }
  return provider;
}
