import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvFile } from "./env.js";
import { loadConfig } from "./config.js";
import { buildProviders } from "./providers/index.js";
import { createLibraryStore, createServer } from "./app.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDirectory = path.resolve(here, "..");

loadEnvFile(rootDirectory);
const config = loadConfig(process.env);
const providers = buildProviders(config);
const libraryStore = createLibraryStore(rootDirectory, config.corpusReloadMs);

try {
  const library = await libraryStore.get();
  console.log(
    `Content loaded: ${library.stats.novels} novel(s), ` +
    `${library.stats.chapters} chapter(s), ${library.stats.references} reference file(s).`
  );
} catch {
  console.error("Content could not be loaded; the assistant endpoints will report an error.");
}

const server = createServer({
  rootDirectory,
  config,
  providers,
  libraryStore
});

server.listen(config.port, config.host, () => {
  const providerNames = config.publicProviders.map(provider => provider.name).join(", ");
  console.log(`Bookroom running at http://localhost:${config.port}`);
  console.log(
    providerNames
      ? `AI providers configured: ${providerNames}.`
      : "No AI providers configured. Reading features still work; set API keys for assistant answers."
  );
});

function shutdown(signal) {
  console.log(`${signal}: shutting down.`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
