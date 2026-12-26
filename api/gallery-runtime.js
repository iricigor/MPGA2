const { TableClient } = require("@azure/data-tables");
const { createClerkClient, verifyToken } = require("@clerk/backend");
const { createGalleryApi, ApiError } = require("./gallery");
const { createPublicKey } = require("node:crypto");

function configuration(env) {
  const mode = env.GALLERY_ENVIRONMENT;
  if (!["local", "preview", "production"].includes(mode)) throw new Error("GALLERY_ENVIRONMENT is required.");
  const prefix = { local: "Mpga2Local", preview: "Mpga2Preview", production: "Mpga2Production" }[mode];
  if (!env.TABLE_STORAGE_TABLE?.startsWith(prefix) || !/^[A-Za-z][A-Za-z0-9]{2,62}$/.test(env.TABLE_STORAGE_TABLE)) {
    throw new Error("The table name must identify the deployment environment.");
  }
  const keyPrefix = mode === "production" ? "sk_live_" : "sk_test_";
  if (!env.CLERK_SECRET_KEY?.startsWith(keyPrefix) || !env.CLERK_JWT_KEY ||
      !env.CLERK_ISSUER || !env.TABLE_STORAGE_CONNECTION_STRING || !env.CLERK_AUTHORIZED_PARTIES) {
    throw new Error("Server-side storage and environment-specific Clerk configuration are required.");
  }
  const parties = env.CLERK_AUTHORIZED_PARTIES.split(",").map((value) => value.trim());
  createPublicKey(env.CLERK_JWT_KEY);
  if (new URL(env.CLERK_ISSUER).protocol !== "https:") throw new Error("The Clerk issuer must use HTTPS.");
  for (const party of parties) {
    const url = new URL(party);
    if (url.origin !== party || (url.protocol !== "https:" && !(mode === "local" && url.hostname === "localhost" && url.protocol === "http:"))) {
      throw new Error("Authorized parties must be exact trusted origins.");
    }
  }
  if (mode !== "local" && /UseDevelopmentStorage=true/i.test(env.TABLE_STORAGE_CONNECTION_STRING)) {
    throw new Error("Azurite is only supported in local mode.");
  }
  if (mode !== "local" && (/DefaultEndpointsProtocol=http(?:;|$)/i.test(env.TABLE_STORAGE_CONNECTION_STRING) ||
      /TableEndpoint=http:\/\//i.test(env.TABLE_STORAGE_CONNECTION_STRING))) {
    throw new Error("Cloud Table Storage must use HTTPS.");
  }
  if (mode !== "local" && env.GALLERY_POLICY_APPROVED !== "true") {
    throw new Error("The operator must approve current persistent-gallery policy text before cloud activation.");
  }
  return { mode, parties };
}

function createAuthentication(env, parties, clerk, verify = verifyToken) {
  return async (request) => {
    const authorization = request.headers.get("authorization");
    if (!authorization?.startsWith("Bearer ")) throw new ApiError(401, "Sign in to access the gallery.");
    let claims;
    try {
      claims = await verify(authorization.slice(7), { jwtKey: env.CLERK_JWT_KEY, authorizedParties: parties });
    } catch {
      throw new ApiError(401, "Your session is invalid or expired. Sign in again.");
    }
    if (claims.iss !== env.CLERK_ISSUER || !parties.includes(claims.azp) ||
        typeof claims.sub !== "string" || !claims.sub.startsWith("user_") || !claims.sid) {
      throw new ApiError(401, "Your session does not belong to this application.");
    }
    const user = await clerk.users.getUser(claims.sub);
    if (user.banned || user.locked) throw new ApiError(403, "Your account cannot access the gallery.");
    const verified = user.emailAddresses.filter((email) => email.verification?.status === "verified");
    verified.sort((a, b) => Number(b.id === user.primaryEmailAddressId) - Number(a.id === user.primaryEmailAddressId));
    const emails = [...new Set(verified.map((email) => email.emailAddress.trim().toLowerCase()))];
    if (!emails.length) throw new ApiError(403, "A verified email address is required to access the gallery.");
    return { subject: claims.sub, emails, name: [user.firstName, user.lastName].filter(Boolean).join(" ") || emails[0] };
  };
}

let handler;
async function gallery(request, context) {
  if (!handler) {
    try {
      const env = process.env;
      const { mode, parties } = configuration(env);
      handler = createGalleryApi({
        table: TableClient.fromConnectionString(env.TABLE_STORAGE_CONNECTION_STRING, env.TABLE_STORAGE_TABLE, {
          allowInsecureConnection: mode === "local",
        }),
        authenticate: createAuthentication(env, parties, createClerkClient({ secretKey: env.CLERK_SECRET_KEY })),
      });
    } catch {
      context.error("Gallery API server configuration is missing or invalid.");
      return { status: 503, headers: { "Cache-Control": "no-store" }, jsonBody: { error: "The persistent gallery is not configured. Contact the operator." } };
    }
  }
  return handler(request, context);
}

module.exports = { gallery, configuration, createAuthentication };
