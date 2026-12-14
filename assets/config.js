window.BOOKROOM_CONFIG = {
  // Leave empty when the reading site and the assistant service are served
  // from the same origin. Otherwise use the assistant server's origin, for
  // example "https://your-assistant.example.com". Never put API keys here.
  assistantApiBase: "",
  // The importer needs a writable content server. Leave empty to use the
  // assistant API base or the current origin. Static GitHub Pages cannot save
  // imports, and a Pages reader cannot fetch chapters saved on another host.
  importApiBase: ""
};
