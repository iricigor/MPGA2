/// <reference types="vite/client" />
import { Clerk } from "@clerk/clerk-js";

// ── Configuration validation ──────────────────────────────────────────────────

const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as
  | string
  | undefined;

if (!publishableKey) {
  throw new Error(
    "Authentication is not configured: VITE_CLERK_PUBLISHABLE_KEY is missing. " +
      "Copy .env.local.example to .env.local and fill in your Clerk pk_test_... key."
  );
}
if (!publishableKey.startsWith("pk_")) {
  throw new Error(
    "VITE_CLERK_PUBLISHABLE_KEY is malformed. It must begin with 'pk_'."
  );
}
if (!publishableKey.startsWith("pk_test_")) {
  throw new Error(
    "VITE_CLERK_PUBLISHABLE_KEY is not a development key. " +
      "This phase requires a pk_test_... key from your Clerk Development instance."
  );
}

// ── DOM helpers ───────────────────────────────────────────────────────────────

type Provider = "google" | "microsoft";

const PROVIDER_SESSION_KEY = "clerk_selected_provider";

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

const clerk = new Clerk(publishableKey);

async function main(): Promise<void> {
  // Show initialization state
  setVisible("#auth-loading", true);
  setVisible("#login-section", false);
  setVisible("#profile-section", false);

  try {
    await clerk.load();
  } catch {
    setVisible("#auth-loading", false);
    setStatusMessage(
      "#init-error",
      "Authentication failed to initialize. Reload the page to try again.",
      true
    );
    setVisible("#init-error", true);
    return;
  }

  setVisible("#auth-loading", false);

  // ── Callback handling ───────────────────────────────────────────────────────
  // Clerk redirects back to the same origin. Handle the OAuth callback if
  // the current URL is a Clerk callback URL (contains __clerk_handshake).
  if (
    window.location.search.includes("__clerk_handshake") ||
    window.location.hash.includes("__clerk_handshake")
  ) {
    setVisible("#callback-loading", true);
    try {
      await clerk.handleRedirectCallback();
      // Clean up the callback query params without a full reload
      const cleanUrl =
        window.location.origin + window.location.pathname;
      window.history.replaceState({}, "", cleanUrl);
    } catch {
      setVisible("#callback-loading", false);
      setStatusMessage(
        "#login-error",
        "Sign-in could not be completed. Please try again.",
        true
      );
      setVisible("#login-section", true);
      return;
    }
    setVisible("#callback-loading", false);
    if (clerk.user) {
      showProfile();
    } else {
      showLoginSection();
    }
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

  // Derive same-origin callback URL at runtime
  const origin = window.location.origin;
  const redirectUrl = `${origin}/`;

  try {
    await clerk.client!.signIn.authenticateWithRedirect({
      strategy,
      redirectUrl,
      redirectUrlComplete: redirectUrl,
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

main().catch((err: unknown) => {
  setVisible("#auth-loading", false);
  setVisible("#callback-loading", false);
  const message =
    err instanceof Error ? err.message : "An unexpected error occurred.";
  setStatusMessage("#init-error", message, true);
  setVisible("#init-error", true);
  console.error(err);
});
