export interface ProfileInformation {
  readonly name: string;
  /** As in the profile. Unlike the name, never the email address in place of a missing one. */
  readonly firstName?: string | null;
  readonly lastName?: string | null;
  readonly email: string;
  readonly imageUrl?: string;
  readonly provider?: string;
  readonly providerBadgeNeeded?: boolean;
}

export function profileInformation(user: ProfileInformation) {
  const email = user.email.trim();
  const name = user.name.trim() || email || "Current user";
  return {
    name,
    email: email || "No email available",
    imageUrl: user.imageUrl || "",
    provider: user.provider?.trim() || "Sign-in provider unavailable",
  };
}

export function signInProvider(
  accounts: readonly { provider?: string; verification?: { strategy?: string | null } | null }[],
  selectedProvider: string | null,
): string {
  const labels: Record<string, string> = { google: "Google", microsoft: "Microsoft" };
  const providers = [...new Set(accounts.flatMap((account) => {
    const strategy = account.provider || account.verification?.strategy || "";
    if (strategy.includes("google")) return ["Google"];
    if (strategy.includes("microsoft")) return ["Microsoft"];
    return [];
  }))];
  if (
    (selectedProvider === "google" || selectedProvider === "microsoft") &&
    providers.includes(labels[selectedProvider])
  ) {
    return labels[selectedProvider];
  }
  if (providers.length > 1) return `${providers.join(" / ")} (linked accounts)`;
  return providers[0] || "Sign-in provider unavailable";
}
