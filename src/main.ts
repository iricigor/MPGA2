/// <reference types="vite/client" />
import { Clerk } from "@clerk/clerk-js";
import { validateClerkPublishableKey } from "./clerk-config";
import { startGallery } from "./gallery";
import { createApiStore } from "./gallery-api";
import { checkApiHealth, renderApiHealth, showApiHealth, waitForApi } from "./api-health";
import type { HealthOptions, HealthResult } from "./api-health";
import { albumAliasAt, demoIsTemporary, favoritesAddress, isDemoPlace, keepDestination, placeAt, searchPath, takeDestination } from "./addresses";
import { signInProvider } from "./user-profile";
import "./api-health.css";

// ── DOM helpers ───────────────────────────────────────────────────────────────

type Provider = "google" | "microsoft";

const PROVIDER_SESSION_KEY = "clerk_selected_provider";

/** Must match the route in public/staticwebapp.config.json. */
const OAUTH_CALLBACK_PATH = "/sso-callback";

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
    await openSignedInGallery();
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
  window.history.replaceState(null, "", takeDestination());

  if (clerk.user) {
    await openSignedInGallery();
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

/** Says what the page in the address needs. Signing in opens it. */
function noteLink(): void {
  const place = placeAt(window.location.pathname);
  setStatusMessage("#link-note", window.location.pathname === favoritesAddress ? "Sign in to see your favorites."
    : window.location.pathname === searchPath ? "Sign in to search your photos."
    : place && isDemoPlace(place) ? demoIsTemporary
    : place || albumAliasAt(window.location.pathname)
      ? `Sign in to open the linked ${place?.photoId ? "photo" : "album"}. Only members of the album can see it.` : "");
}

function showLoginSection(): void {
  setVisible("#login-section", true);
  noteLink();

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
  // Keep the small public request alive across the provider redirect; sign-in never waits for it.
  void checkApiHealth(undefined, true);
  const buttons = document.querySelectorAll<HTMLButtonElement>(
    "[data-login-provider]"
  );

  // Prevent duplicate submissions
  buttons.forEach((b) => (b.disabled = true));
  setStatusMessage("#login-error", "");

  keepDestination(window.location.pathname + window.location.search);
  // Record selected provider for session restoration (non-sensitive)
  try {
    sessionStorage.setItem(PROVIDER_SESSION_KEY, provider);
  } catch {
    // sessionStorage unavailable — continue without it
  }

  const strategy: "oauth_google" | "oauth_microsoft" =
    provider === "google" ? "oauth_google" : "oauth_microsoft";

  // Derive the same-origin URL at runtime. First-time and returning users both
  // come back to it, so completeOAuth() can finish either flow.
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

// ── Signed-in user ────────────────────────────────────────────────────────────

/** Full name, or primary email when the provider shares no name. */
function displayName(user = clerk.user!): string {
  return (
    [user.firstName, user.lastName].filter(Boolean).join(" ").trim() ||
    user.primaryEmailAddress?.emailAddress ||
    "you"
  );
}

function currentSignInProvider(user = clerk.user!): string {
  let selectedProvider: string | null = null;
  try {
    selectedProvider = sessionStorage.getItem(PROVIDER_SESSION_KEY);
  } catch {
    // The linked account information remains available without sessionStorage.
  }
  return signInProvider(user.externalAccounts ?? [], selectedProvider);
}

// ── Gallery ───────────────────────────────────────────────────────────────────

function showGallery(open: boolean): void {
  setVisible("#welcome", !open);
  setVisible("#gallery", open);
  document.body.classList.toggle("gallery-open", open);
  setStatusMessage("#login-error", "");
}

/**
 * Waits for the HTTP host before opening the gallery for the Clerk user.
 * Album roles and all access decisions are loaded from the server.
 */
async function openSignedInGallery(): Promise<void> {
  cancelApiStartup();
  stopWatchingAccount();
  if (!clerk.user) return;
  const user = clerk.user;
  const userId = user.id;
  let accountChanged = false;
  let close = (): void => {};
  const controller = new AbortController();
  apiStartup = controller;
  apiPolling = false;
  showGallery(false);
  setVisible("#login-section", false);
  setVisible("#service-startup", true);
  setVisible("#service-retry", false);
  setStatusMessage("#service-status", "Starting the service...");
  getElement<HTMLElement>("#service-status").dataset.state = "starting";
  stopWatchingAccount = clerk.addListener(({ user }) => {
    if (user === undefined || user?.id === userId) return;
    accountChanged = true;
    stopWatchingAccount();
    cancelApiStartup();
    close();
    apiPolling = false;
    if (user) {
      void openSignedInGallery();
      return;
    }
    showGallery(false);
    showLoginSection();
    setStatusMessage("#login-error", "Your session ended. Please sign in again.", true);
  }, { skipInitialEmit: true });

  // The check at the start of the page is enough, unless the person took longer to sign in.
  const recent = lastCheck && Date.now() - lastCheck.startedAt < 10_000 ? lastCheck.result : undefined;
  const result = await waitForApi(controller.signal, recent).catch((error: unknown) => {
    if (!controller.signal.aborted) throw error;
    return undefined;
  });
  if (!result || controller.signal.aborted) return;
  apiStartup = undefined;
  if (!result.alive) {
    getElement<HTMLElement>("#service-status").dataset.state = "unavailable";
    setStatusMessage("#service-status", result.message, true);
    setVisible("#service-retry", true);
    getElement<HTMLButtonElement>("#service-retry").focus();
    return;
  }
  setVisible("#service-startup", false);
  renderApiHealth(getElement<HTMLElement>("#api-health"), result);
  apiPolling = true;
  showGallery(true);
  close = startGallery(
    getElement<HTMLElement>("#gallery"),
    {
      name: displayName(user),
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.primaryEmailAddress?.emailAddress ?? "",
      role: "Reader",
      imageUrl: user.imageUrl,
      provider: currentSignInProvider(user),
      providerBadgeNeeded: user.publicMetadata.providerBadgeNeeded === true,
    },
    () => { if (!accountChanged) void signOut(); },
    createApiStore({
      id: user.id,
      name: displayName(user),
      email: user.primaryEmailAddress?.emailAddress ?? "",
      role: "Reader",
    }, () => clerk.session?.getToken() ?? Promise.resolve(null)),
    {
      onDemo: async () => {
        if (await signOut()) demoLogin.click();
      },
    },
  );
}

let stopWatchingAccount = (): void => {};
let apiStartup: AbortController | undefined;
let apiPolling = false;
let lastCheck: { result: Promise<HealthResult>; startedAt: number } | undefined;

function cancelApiStartup(): void {
  apiStartup?.abort();
  apiStartup = undefined;
  setVisible("#service-startup", false);
}

getElement<HTMLButtonElement>("#service-retry").addEventListener("click", () => void openSignedInGallery());
getElement<HTMLButtonElement>("#service-signout").addEventListener("click", () => void signOut());

/** Returns whether the session ended. */
async function signOut(): Promise<boolean> {
  cancelApiStartup();
  apiPolling = false;
  stopWatchingAccount();
  showGallery(false);
  window.history.replaceState(null, "", "/");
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
  cancelApiStartup();
  stopWatchingAccount();
  apiPolling = false;
  window.history.replaceState(null, "", "/");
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
      window.history.replaceState(null, "", "/");
      noteLink();
      demoLogin.focus();
    }
  );
});

window.addEventListener("popstate", noteLink);

const healthOptions: HealthOptions = {
  shouldPoll: () => apiPolling,
  onCheck: (result) => { lastCheck = { result, startedAt: Date.now() }; },
};
let stopApiHealth = showApiHealth(getElement<HTMLElement>("#api-health"), healthOptions);
window.addEventListener("pagehide", () => {
  stopApiHealth();
  apiStartup?.abort();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    stopApiHealth = showApiHealth(getElement<HTMLElement>("#api-health"), healthOptions);
    if (clerk?.user && !apiPolling) void openSignedInGallery();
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
