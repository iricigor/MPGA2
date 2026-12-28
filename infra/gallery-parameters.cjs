const { clerkConfiguration } = require("../api/gallery-runtime");

function parameters(env) {
  const mode = env.GALLERY_ENVIRONMENT;
  if (!["development", "production"].includes(mode) || !env.APP_NAME || !env.PRINCIPAL || !env.GROUP) {
    throw new Error("Missing deployment target or principal.");
  }
  if (env.RESET_CONFIRMATION && (mode !== "development" || env.RESET_CONFIRMATION !== "RESET DEVELOPMENT")) {
    throw new Error("Only a confirmed development reset is allowed.");
  }
  const { parties } = clerkConfiguration({
    ...env,
    CLERK_ISSUER: env.ISSUER, CLERK_AUTHORIZED_PARTIES: env.ORIGINS,
  });
  const values = {
    mode, appName: env.APP_NAME, deploymentPrincipalId: env.PRINCIPAL, origins: parties,
    clerkIssuer: env.ISSUER, clerkSecret: env.CLERK_SECRET_KEY,
    clerkWebhookSigningSecret: env.CLERK_WEBHOOK_SIGNING_SECRET ?? "",
    policyApproved: env.GALLERY_POLICY_APPROVED === "true",
    allowNative: env.CLERK_ALLOW_NATIVE === "true",
    photoSearch: env.GALLERY_PHOTO_SEARCH === "true",
    globalAdminEmail: env.GALLERY_GLOBAL_ADMIN_EMAIL ?? "",
  };
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
}

if (require.main === module) {
  if (process.stdout.isTTY) throw new Error("Redirect deployment parameters to a private temporary file.");
  process.stdout.write(JSON.stringify(parameters(process.env)));
}

module.exports = { parameters };
