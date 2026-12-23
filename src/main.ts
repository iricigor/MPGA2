/// <reference types="vite/client" />
import { Clerk } from "@clerk/clerk-js";
import { startGallery } from "./gallery";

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
  const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as
    | string
    | undefined;

  if (!publishableKey) {
    throw new Error(
      "Authentication is not configured: VITE_CLERK_PUBLISHABLE_KEY is missing. " +
        "Copy .env.local.example to .env.local and fill in your Clerk pk_test_... key."
    );
  }
  if (publishableKey.startsWith("pk_live_")) {
    throw new Error(
      "VITE_CLERK_PUBLISHABLE_KEY is not a development key. " +
        "This phase requires a pk_test_... key from your Clerk Development instance."
    );
  }
  try {
    if (publishableKey.startsWith("pk_test_")) return new Clerk(publishableKey);
  } catch {
    // Reported below, without the SDK message, which repeats the key.
  }
  throw new Error(
    "VITE_CLERK_PUBLISHABLE_KEY is malformed. Copy the pk_test_... key again from the Clerk Dashboard."
  );
}

// This page renders every state itself. Without this, Clerk reloads the page or
// opens its hosted pages, and clerk.user is not yet set when its calls return.
const stayOnPage = async (): Promise<void> => {};

async function main(): Promise<void> {
  // Show initialization state
  setVisible("#auth-loading", true);
  setVisible("#login-section", false);
  setVisible("#profile-section", false);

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
    showProfile();
    return;
  }

  // ── Anonymous state ─────────────────────────────────────────────────────────
  showLoginSection();
}

// ── OAuth callback ────────────────────────────────────────────────────────────

/**
 * Finish a provider redirect. A first-time user has no Clerk user or session
 * until handleRedirectCallback() turns the sign-in attempt into a sign-up.
 */
async function completeOAuth(): Promise<void> {
  setVisible("#callback-loading", true);
  try {
    await clerk.handleRedirectCallback({}, stayOnPage);
  } catch (err: unknown) {
    console.error("Clerk could not complete the OAuth callback.", err);
  }
  setVisible("#callback-loading", false);
  window.history.replaceState(null, "", "/");

  if (clerk.user) {
    showProfile();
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
  setVisible("#profile-section", false);
  setVisible("#callback-loading", false);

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

  // Derive same-origin URLs at runtime
  const origin = window.location.origin;

  try {
    await clerk.client!.signIn.authenticateWithRedirect({
      strategy,
      redirectUrl: `${origin}${OAUTH_CALLBACK_PATH}`,
      redirectUrlComplete: `${origin}/`,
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

// ── Profile section ───────────────────────────────────────────────────────────

function showProfile(): void {
  setVisible("#login-section", false);
  setVisible("#callback-loading", false);
  setVisible("#profile-section", true);

  const user = clerk.user!;

  // Greeting: full name or primary email
  const greeting =
    [user.firstName, user.lastName].filter(Boolean).join(" ").trim() ||
    user.primaryEmailAddress?.emailAddress ||
    "you";

  const greetingEl = document.querySelector("#profile-greeting");
  if (greetingEl) greetingEl.textContent = `Hello, ${greeting}`;

  // Primary email
  const emailEl = document.querySelector("#profile-email");
  if (emailEl)
    emailEl.textContent =
      user.primaryEmailAddress?.emailAddress ?? "(no email)";

  // Provider label
  const storedProvider = (() => {
    try {
      return sessionStorage.getItem(PROVIDER_SESSION_KEY) as Provider | null;
    } catch {
      return null;
    }
  })();

  const externalAccounts = user.externalAccounts ?? [];
  let detectedProvider: Provider | null = null;

  if (externalAccounts.length === 1) {
    const strategy = externalAccounts[0].verification?.strategy ?? "";
    if (strategy.includes("google")) detectedProvider = "google";
    else if (
      strategy.includes("microsoft") ||
      strategy.includes("oauth_microsoft")
    )
      detectedProvider = "microsoft";
  }

  const resolvedProvider: Provider | null =
    detectedProvider ?? storedProvider ?? null;

  const providerLabelEl = document.querySelector("#profile-provider");
  if (providerLabelEl) {
    if (resolvedProvider === "google") {
      providerLabelEl.textContent = "Google";
    } else if (resolvedProvider === "microsoft") {
      providerLabelEl.textContent = "Microsoft";
    } else {
      providerLabelEl.textContent = "Social sign-in";
    }
  }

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

  // Logout button
  const logoutBtn =
    document.querySelector<HTMLButtonElement>("#logout-button");
  if (logoutBtn) {
    const fresh = logoutBtn.cloneNode(true) as HTMLButtonElement;
    logoutBtn.parentNode?.replaceChild(fresh, logoutBtn);
    fresh.addEventListener("click", async () => {
      fresh.disabled = true;
      await clerk.signOut();
      try {
        sessionStorage.removeItem(PROVIDER_SESSION_KEY);
      } catch {
        // ignore
      }
      setVisible("#profile-section", false);
      showLoginSection();
    });
  }
}

// ── Demo gallery ──────────────────────────────────────────────────────────────

function showGallery(open: boolean): void {
  setVisible("#welcome", !open);
  setVisible("#gallery", open);
  document.body.classList.toggle("gallery-open", open);
  setStatusMessage("#login-error", "");
}

const demoLogin = getElement<HTMLButtonElement>("#demo-login");
demoLogin.addEventListener("click", () => {
  showGallery(true);
  startGallery(
    getElement<HTMLElement>("#gallery"),
    { name: "Demo Admin", email: "demo.admin@example.com", role: "Admin" },
    () => {
      showGallery(false);
      demoLogin.focus();
    }
  );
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
