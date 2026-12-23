import { startGallery } from "./gallery";

function byId(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing element #${id}`);
  }
  return element;
}

const welcome = byId("welcome");
const gallery = byId("gallery");
const loginMessage = byId("login-message");
const demoLogin = byId("demo-login");

function showGallery(open: boolean): void {
  welcome.hidden = open;
  gallery.hidden = !open;
  document.body.classList.toggle("gallery-open", open);
  loginMessage.textContent = "";
}

demoLogin.addEventListener("click", () => {
  showGallery(true);
  startGallery(
    gallery,
    { name: "Demo Admin", email: "demo.admin@example.com", role: "Admin" },
    () => {
      showGallery(false);
      demoLogin.focus();
    },
  );
});

document
  .querySelectorAll<HTMLButtonElement>("[data-login-provider]")
  .forEach((button) => {
    button.addEventListener("click", () => {
      const provider =
        button.dataset.loginProvider === "google" ? "Google" : "Microsoft";
      loginMessage.textContent = `${provider} login is not available yet. Continue as demo admin instead.`;
    });
  });
