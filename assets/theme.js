const KEY = "bookroom.theme.v1";
const VALID = new Set(["light", "dark", "system"]);
const media = window.matchMedia("(prefers-color-scheme: dark)");

export function getTheme() {
  try {
    const stored = localStorage.getItem(KEY);
    if (VALID.has(stored)) return stored;
    const legacy = localStorage.getItem("bookroom-theme");
    return legacy === "dark" || legacy === "light" ? legacy : "system";
  } catch {
    return "system";
  }
}

export function getEffectiveTheme() {
  const theme = getTheme();
  if (theme === "system") return media.matches ? "dark" : "light";
  return theme;
}

function apply() {
  const theme = getTheme();
  const effective = getEffectiveTheme();
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.style.colorScheme = effective;

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", effective === "dark" ? "#0d0d0d" : "#ffffff");

  document.querySelectorAll("[data-theme-toggle]").forEach(button => {
    button.setAttribute("data-effective-theme", effective);
    button.setAttribute(
      "aria-label",
      effective === "dark" ? "Switch to light theme" : "Switch to dark theme"
    );
    button.setAttribute("title", effective === "dark" ? "Light theme" : "Dark theme");
  });

  document.querySelectorAll("[data-theme-choice]").forEach(button => {
    const selected = button.dataset.themeChoice === theme;
    button.setAttribute("aria-pressed", String(selected));
    button.classList.toggle("is-selected", selected);
  });
}

export function setTheme(theme) {
  const value = VALID.has(theme) ? theme : "system";
  try {
    localStorage.setItem(KEY, value);
  } catch {
    // Private browsing can reject writes; the visual change still applies.
  }
  apply();
  window.dispatchEvent(new CustomEvent("bookroom:themechange", {
    detail: { theme: value, effective: getEffectiveTheme() }
  }));
}

function toggleTheme() {
  setTheme(getEffectiveTheme() === "dark" ? "light" : "dark");
}

let initialised = false;

export function initThemeControls() {
  apply();
  if (initialised) return;
  initialised = true;

  document.querySelectorAll("[data-theme-toggle]").forEach(button => {
    button.addEventListener("click", toggleTheme);
  });

  document.querySelectorAll("[data-theme-choice]").forEach(button => {
    button.addEventListener("click", () => setTheme(button.dataset.themeChoice));
  });

  const onSchemeChange = () => {
    if (getTheme() === "system") apply();
  };
  if (typeof media.addEventListener === "function") {
    media.addEventListener("change", onSchemeChange);
  } else if (typeof media.addListener === "function") {
    media.addListener(onSchemeChange);
  }
  window.addEventListener("bookroom:themechange", apply);
}
