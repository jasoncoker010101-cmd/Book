(function () {
  try {
    var key = "bookroom.theme.v1";
    var stored = localStorage.getItem(key);
    if (!stored) {
      var legacy = localStorage.getItem("bookroom-theme");
      stored = legacy === "dark" ? "dark" : legacy === "light" ? "light" : "system";
    }
    if (stored !== "light" && stored !== "dark") stored = "system";
    document.documentElement.setAttribute("data-theme", stored);
  } catch (error) {
    document.documentElement.setAttribute("data-theme", "system");
  }
})();
