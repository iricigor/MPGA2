// Run before the body is parsed so the first paint uses the saved scheme.
(() => {
  const key = "galleb.appearance";
  const root = document.documentElement;
  let preference = "system";
  try {
    const saved = localStorage.getItem(key);
    if (saved === "light" || saved === "dark") preference = saved;
  } catch (error) {
    console.warn("Could not read appearance preference.", error);
  }
  root.dataset.appearance = preference;

  document.addEventListener("DOMContentLoaded", () => {
    const select = document.querySelector("#appearance");
    if (!select) return;
    select.value = preference;
    select.addEventListener("change", () => {
      root.dataset.appearance = select.value;
      try {
        localStorage.setItem(key, select.value);
      } catch (error) {
        console.warn("Appearance applies only to this page.", error);
      }
    });
  });
})();
