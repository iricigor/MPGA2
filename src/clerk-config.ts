export function validateClerkPublishableKey(
  publishableKey: string | undefined,
  environment: string | undefined,
): string {
  const authEnvironment = environment ?? "development";
  if (authEnvironment !== "development" && authEnvironment !== "production") {
    throw new Error(
      "VITE_CLERK_ENVIRONMENT must be development or production.",
    );
  }

  const prefix = authEnvironment === "production" ? "pk_live_" : "pk_test_";
  if (!publishableKey) {
    throw new Error(
      `Authentication is not configured: VITE_CLERK_PUBLISHABLE_KEY is missing. ` +
        `Use a ${prefix}... key from the Clerk ${authEnvironment} instance.`,
    );
  }
  if (!publishableKey.startsWith(prefix)) {
    throw new Error(
      `VITE_CLERK_PUBLISHABLE_KEY must be a ${prefix}... key for ${authEnvironment} authentication.`,
    );
  }

  const payload = publishableKey.slice(prefix.length);
  let decoded: string;
  try {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) throw new Error();
    decoded = atob(payload);
  } catch {
    throw new Error(
      "VITE_CLERK_PUBLISHABLE_KEY is malformed. Copy the publishable key again from the Clerk Dashboard.",
    );
  }

  const hostname = decoded.slice(0, -1);
  const labels = hostname.split(".");
  if (
    !decoded.endsWith("$") ||
    hostname.length > 253 ||
    labels.length < 2 ||
    labels.some(
      (label) =>
        !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label),
    )
  ) {
    throw new Error(
      "VITE_CLERK_PUBLISHABLE_KEY is malformed. Copy the publishable key again from the Clerk Dashboard.",
    );
  }
  return publishableKey;
}
