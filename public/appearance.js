// Run before the body is parsed so the first paint uses the saved scheme.
(() => {
  const key = "galleb.appearance";
  const root = document.documentElement;
  let preference = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  try {
    const saved = localStorage.getItem(key);
    if (saved === "light" || saved === "dark") preference = saved;
  } catch (error) {
    console.warn("Could not read appearance preference.", error);
  }
  root.dataset.appearance = preference;
  try {
    const accent = localStorage.getItem("galleb.accent");
    if (["teal", "green", "amber", "rose", "violet"].includes(accent)) root.dataset.accent = accent;
    if (localStorage.getItem("galleb.background-effects") === "off") root.dataset.backgroundEffects = "off";
  } catch {
    // The default accent and the background effects stay.
  }
  try {
    if (localStorage.getItem("galleb.album-shadows") === "stronger") root.dataset.albumShadows = "stronger";
  } catch (error) {
    console.warn("Could not read album shadow preference.", error);
  }
  const savePreference = () => {
    try {
      localStorage.setItem(key, preference);
    } catch (error) {
      console.warn("Appearance applies only to this page.", error);
    }
  };
  savePreference();

  document.addEventListener("DOMContentLoaded", () => {
    const button = document.querySelector("#appearance");
    if (!button) return;
    const updateButton = () => {
      const label = preference === "dark" ? "Switch to light theme" : "Switch to dark theme";
      button.setAttribute("aria-label", label);
      button.title = label;
    };
    updateButton();
    button.addEventListener("click", () => {
      preference = preference === "dark" ? "light" : "dark";
      root.dataset.appearance = preference;
      updateButton();
      savePreference();
    });
  });
})();
