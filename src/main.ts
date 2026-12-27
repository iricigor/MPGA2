/// <reference types="vite/client" />
import { Clerk } from "@clerk/clerk-js";
import { validateClerkPublishableKey } from "./clerk-config";
import { startGallery } from "./gallery";
import { createApiStore } from "./gallery-api";
import { showApiHealth } from "./api-health";
import { signInProvider } from "./user-profile";
import "./api-health.css";

// ── DOM helpers ───────────────────────────────────────────────────────────────

type Provider = "google" | "microsoft";

const PROVIDER_SESSION_KEY = "clerk_selected_provider";

/** Must match the route in public/staticwebapp.config.json. */
const OAUTH_CALLBACK_PATH = "/sso-callback";

/** Replace unsafe characters so the value is safe to inject into text nodes. */
function escapeText(value: string): string {
  const div = document.createElement("div");
  div.appendChild(document.createTextNode(value));
  return div.innerHTML;
}

function getElement<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`Element not found: ${selector}`);
  return el;
}

function setVisible(selector: string, visible: boolean): void {
  const el = document.querySelector<HTMLElement>(selector);
  if (el) el.hidden = !visible;
}

function setStatusMessage(
  selector: string,
  message: string,
  isError = false
): void {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return;
  el.textContent = message;
  el.setAttribute("role", isError ? "alert" : "status");
  el.hidden = !message;
}

// ── Clerk initialization ──────────────────────────────────────────────────────

let clerk: Clerk;

function createClerk(): Clerk {
  const publishableKey = validateClerkPublishableKey(
    import.meta.env.VITE_CLERK_PUBLISHABLE_KEY,
    import.meta.env.VITE_CLERK_ENVIRONMENT,
  );
  try {
    return new Clerk(publishableKey);
  } catch {
    // Reported below, without the SDK message, which repeats the key.
  }
  throw new Error(
    "VITE_CLERK_PUBLISHABLE_KEY is malformed. Copy the publishable key again from the Clerk Dashboard."
  );
}

// This page renders every state itself. Without this, Clerk reloads the page or
// opens its hosted pages, and clerk.user is not yet set when its calls return.
const stayOnPage = async (): Promise<void> => {};

async function main(): Promise<void> {
  // Show initialization state
  setVisible("#auth-loading", true);
  setVisible("#login-section", false);

  clerk = createClerk();
  try {
    await clerk.load({ routerPush: stayOnPage, routerReplace: stayOnPage });
  } catch {
    throw new Error(
      "Authentication failed to initialize. Reload the page to try again."
    );
  }

  setVisible("#auth-loading", false);

  if (window.location.pathname === OAUTH_CALLBACK_PATH) {
    await completeOAuth();
    return;
  }

  // ── Restore session ─────────────────────────────────────────────────────────
  if (clerk.user) {
    openSignedInGallery();
    return;
  }

  // ── Anonymous state ─────────────────────────────────────────────────────────
  showLoginSection();
}

// ── OAuth callback ────────────────────────────────────────────────────────────

/**
 * Finish a provider redirect. A returning user is already signed in here, but a
 * first-time user has no Clerk user or session until handleRedirectCallback()
 * turns the sign-in attempt into a sign-up.
 */
async function completeOAuth(): Promise<void> {
  if (!clerk.user) {
    setVisible("#callback-loading", true);
    try {
      await clerk.handleRedirectCallback({}, stayOnPage);
    } catch (err: unknown) {
      console.error("Clerk could not complete the OAuth callback.", err);
    }
    setVisible("#callback-loading", false);
  }
  window.history.replaceState(null, "", "/");

  if (clerk.user) {
    openSignedInGallery(showWelcomePopup);
    return;
  }
  showLoginSection();
  setStatusMessage(
    "#login-error",
    "Sign-in could not be completed. Please try again.",
    true
  );
}

// ── Login section ─────────────────────────────────────────────────────────────

function showLoginSection(): void {
  setVisible("#login-section", true);

  const loginButtons =
    document.querySelectorAll<HTMLButtonElement>("[data-login-provider]");

  loginButtons.forEach((button) => {
    // Remove any pre-existing listeners by cloning
    const fresh = button.cloneNode(true) as HTMLButtonElement;
    button.parentNode?.replaceChild(fresh, button);

    fresh.addEventListener("click", async (event) => {
      event.preventDefault();
      const provider = fresh.dataset.loginProvider as Provider;
      await startOAuth(provider);
    });
  });
}

async function startOAuth(provider: Provider): Promise<void> {
  const buttons = document.querySelectorAll<HTMLButtonElement>(
    "[data-login-provider]"
  );

  // Prevent duplicate submissions
  buttons.forEach((b) => (b.disabled = true));
  setStatusMessage("#login-error", "");

  // Record selected provider for session restoration (non-sensitive)
  try {
    sessionStorage.setItem(PROVIDER_SESSION_KEY, provider);
  } catch {
    // sessionStorage unavailable — continue without it
  }

  const strategy: "oauth_google" | "oauth_microsoft" =
    provider === "google" ? "oauth_google" : "oauth_microsoft";

  // Derive the same-origin URL at runtime. First-time and returning users both
  // come back to it, which tells a completed login apart from a page reload.
  const callbackUrl = `${window.location.origin}${OAUTH_CALLBACK_PATH}`;

  try {
    await clerk.client!.signIn.authenticateWithRedirect({
      strategy,
      redirectUrl: callbackUrl,
      redirectUrlComplete: callbackUrl,
    });
  } catch (err: unknown) {
    buttons.forEach((b) => (b.disabled = false));
    const message =
      err instanceof Error && err.message
        ? `Sign-in failed: ${err.message}. Please try again.`
        : "Sign-in failed. Please try again.";
    setStatusMessage("#login-error", message, true);
    try {
      sessionStorage.removeItem(PROVIDER_SESSION_KEY);
    } catch {
      // ignore
    }
  }
}

// ── Welcome popup ─────────────────────────────────────────────────────────────

/** Full name, or primary email when the provider shares no name. */
function displayName(): string {
  const user = clerk.user!;
  return (
    [user.firstName, user.lastName].filter(Boolean).join(" ").trim() ||
    user.primaryEmailAddress?.emailAddress ||
    "you"
  );
}

function currentSignInProvider(): string {
  let selectedProvider: string | null = null;
  try {
    selectedProvider = sessionStorage.getItem(PROVIDER_SESSION_KEY);
  } catch {
    // The linked account information remains available without sessionStorage.
  }
  return signInProvider(clerk.user!.externalAccounts ?? [], selectedProvider);
}

function showWelcomePopup(): void {
  const user = clerk.user!;
  const greeting = displayName();

  const greetingEl = document.querySelector("#welcome-greeting");
  if (greetingEl) greetingEl.textContent = `Welcome, ${greeting}!`;

  // Primary email
  const emailEl = document.querySelector("#profile-email");
  if (emailEl)
    emailEl.textContent =
      user.primaryEmailAddress?.emailAddress ?? "(no email)";

  const providerLabelEl = document.querySelector("#profile-provider");
  if (providerLabelEl) providerLabelEl.textContent = currentSignInProvider();

  // Avatar: provider image or generated initials
  const avatarImg = document.querySelector<HTMLImageElement>("#profile-avatar");
  const avatarInitials = document.querySelector<HTMLElement>(
    "#profile-avatar-initials"
  );

  const imageUrl = user.imageUrl;
  if (avatarImg) {
    if (imageUrl) {
      avatarImg.src = imageUrl;
      avatarImg.alt = escapeText(greeting);
      avatarImg.hidden = false;
      if (avatarInitials) avatarInitials.hidden = true;
    } else {
      avatarImg.hidden = true;
      if (avatarInitials) {
        const initials = [user.firstName, user.lastName]
          .filter(Boolean)
          .map((n) => n![0].toUpperCase())
          .join("")
          .slice(0, 2);
        avatarInitials.textContent = initials || "?";
        avatarInitials.hidden = false;
      }
    }
  }

  // Clicks inside the popup and on its backdrop both reach the dialog.
  const popup = getElement<HTMLDialogElement>("#welcome-popup");
  popup.onclick = () => popup.close();
  popup.showModal();
}

// ── Gallery ───────────────────────────────────────────────────────────────────

function showGallery(open: boolean): void {
  setVisible("#welcome", !open);
  setVisible("#gallery", open);
  document.body.classList.toggle("gallery-open", open);
  setStatusMessage("#login-error", "");
}

/**
 * Opens the gallery for the Clerk user and returns its logout function.
 * Album roles and all access decisions are loaded from the server; onReady runs
 * once the server confirms that this user may open the gallery.
 */
function openSignedInGallery(onReady?: () => void): () => void {
  const userId = clerk.user!.id;
  let accountChanged = false;
  showGallery(true);
  const close = startGallery(
    getElement<HTMLElement>("#gallery"),
    {
      name: displayName(),
      email: clerk.user!.primaryEmailAddress?.emailAddress ?? "",
      role: "Reader",
      imageUrl: clerk.user!.imageUrl,
      provider: currentSignInProvider(),
    },
    () => { if (!accountChanged) void signOut(); },
    createApiStore({
      id: clerk.user!.id,
      name: displayName(),
      email: clerk.user!.primaryEmailAddress?.emailAddress ?? "",
      role: "Reader",
    }, () => clerk.session?.getToken() ?? Promise.resolve(null)),
    {
      onReady,
      onDemo: async () => {
        if (await signOut()) demoLogin.click();
      },
    },
  );
  // Another tab can end the session or switch accounts. Never leave this user's
  // gallery open for the next one. The user is undefined while Clerk is switching.
  stopWatchingAccount = clerk.addListener(({ user }) => {
    if (user === undefined || user?.id === userId) return;
    accountChanged = true;
    stopWatchingAccount();
    close();
    getElement<HTMLDialogElement>("#welcome-popup").close();
    if (user) {
      openSignedInGallery();
      return;
    }
    showGallery(false);
    showLoginSection();
    setStatusMessage("#login-error", "Your session ended. Please sign in again.", true);
  }, { skipInitialEmit: true });
  return close;
}

let stopWatchingAccount = (): void => {};

/** Returns whether the session ended. */
async function signOut(): Promise<boolean> {
  stopWatchingAccount();
  showGallery(false);
  setVisible("#login-section", false);
  setVisible("#logout-loading", true);
  let failed = false;
  try {
    await clerk.signOut();
  } catch (err: unknown) {
    failed = true;
    console.error("Clerk could not end the session.", err);
  }
  try {
    sessionStorage.removeItem(PROVIDER_SESSION_KEY);
  } catch {
    // ignore
  }
  setVisible("#logout-loading", false);
  showLoginSection();
  demoLogin.focus();
  if (failed) {
    setStatusMessage(
      "#login-error",
      "Logging out did not finish, so you may still be logged in. Reload the page and log out again.",
      true
    );
  }
  return !failed;
}

const demoLogin = getElement<HTMLButtonElement>("#demo-login");
demoLogin.addEventListener("click", () => {
  showGallery(true);
  startGallery(
    getElement<HTMLElement>("#gallery"),
    {
      name: "Demo Admin",
      email: "demo.admin@example.com",
      role: "Admin",
      provider: "Browser-local demo (no account)",
    },
    () => {
      showGallery(false);
      demoLogin.focus();
    }
  );
});

let stopApiHealth = showApiHealth(getElement<HTMLElement>("#api-health"));
window.addEventListener("pagehide", () => stopApiHealth());
window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    stopApiHealth = showApiHealth(getElement<HTMLElement>("#api-health"));
  }
});

main().catch((err: unknown) => {
  setVisible("#auth-loading", false);
  const message =
    err instanceof Error ? err.message : "An unexpected error occurred.";
  setStatusMessage("#init-error", message, true);
  console.error(err);

  // The demo does not need Clerk, so keep it available.
  showLoginSection();
  document
    .querySelectorAll<HTMLButtonElement>("[data-login-provider]")
    .forEach((button) => (button.disabled = true));
});
