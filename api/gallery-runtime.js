const { galleryTable, storageTarget } = require("./storage");
const { galleryMedia } = require("./media");
const { createClerkClient, verifyToken } = require("@clerk/backend");
const { createGalleryApi, ApiError } = require("./gallery");
const { createPeople } = require("./uploaders");
const { createStoragePricing } = require("./storage-pricing");
const { photoSearchQueue } = require("./photo-search");
const { createPublicKey } = require("node:crypto");

function clerkConfiguration(env) {
  const mode = env.GALLERY_ENVIRONMENT;
  const keyPrefix = mode === "production" ? "sk_live_" : "sk_test_";
  if (!env.CLERK_SECRET_KEY?.startsWith(keyPrefix) ||
      !env.CLERK_ISSUER || !env.CLERK_AUTHORIZED_PARTIES) {
    throw new Error("Server-side storage and environment-specific Clerk configuration are required.");
  }
  const parties = env.CLERK_AUTHORIZED_PARTIES.split(",").map((value) => value.trim());
  if (env.CLERK_JWT_KEY) createPublicKey(env.CLERK_JWT_KEY);
  if (new URL(env.CLERK_ISSUER).protocol !== "https:") throw new Error("The Clerk issuer must use HTTPS.");
  for (const party of parties) {
    const url = new URL(party);
    if (party.includes("*") || url.origin !== party || (url.protocol !== "https:" && !(mode === "local" && url.hostname === "localhost" && url.protocol === "http:"))) {
      throw new Error("Authorized parties must be exact trusted origins.");
    }
  }
  if (env.CLERK_ALLOW_NATIVE && !["true", "false"].includes(env.CLERK_ALLOW_NATIVE)) {
    throw new Error("CLERK_ALLOW_NATIVE must be true or false.");
  }
  if (mode !== "local" && env.GALLERY_POLICY_APPROVED !== "true") {
    throw new Error("The operator must approve current persistent-gallery policy text before cloud activation.");
  }
  return { mode, parties };
}

function configuration(env) {
  storageTarget(env);
  return clerkConfiguration(env);
}

/**
 * How long a photo may be on its way after its token has expired. Tokens are valid for a minute, but Azure passes a
 * photo on only when all of it has arrived, and the website and the app allow three minutes for that.
 */
const uploadTime = 180_000;

function createAuthentication(env, parties, clerk, verify = verifyToken) {
  return async (request) => {
    const authorization = request.headers.get("authorization");
    if (!authorization?.startsWith("Bearer ")) throw new ApiError(401, "Sign in to access the gallery.");
    const expired = () => new ApiError(401, "Your session is invalid or expired. Sign in again.");
    const isUpload = request.method === "POST" && request.params?.resource === "photos" && !request.params.recordId;
    let claims;
    try {
      const verification = env.CLERK_JWT_KEY ? { jwtKey: env.CLERK_JWT_KEY } : { secretKey: env.CLERK_SECRET_KEY };
      claims = await verify(authorization.slice(7), { ...verification, authorizedParties: parties, ...(isUpload && { clockSkewInMs: uploadTime }) });
    } catch {
      throw expired();
    }
    // Clerk copies azp from the browser's Origin header, so a mobile app's token has none.
    const native = env.CLERK_ALLOW_NATIVE === "true" && claims.azp === undefined;
    if (claims.iss !== env.CLERK_ISSUER || !(native || parties.includes(claims.azp)) ||
        typeof claims.sub !== "string" || !claims.sub.startsWith("user_") || !claims.sid) {
      throw new ApiError(401, "Your session does not belong to this application.");
    }
    // An expired token doesn't show whether the person has signed out since.
    const [user, session] = await Promise.all([
      clerk.users.getUser(claims.sub), isUpload && claims.exp * 1000 <= Date.now() ? clerk.sessions.getSession(claims.sid) : undefined,
    ]);
    if (session && session.status !== "active") throw expired();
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
      const { parties } = configuration(env);
      const clerk = createClerkClient({ secretKey: env.CLERK_SECRET_KEY });
      handler = createGalleryApi({
        table: galleryTable(env),
        media: galleryMedia(env),
        globalAdminEmail: env.GALLERY_GLOBAL_ADMIN_EMAIL,
        authenticate: createAuthentication(env, parties, clerk),
        people: createPeople(clerk),
        storagePricing: createStoragePricing(env),
        photoSearch: photoSearchQueue(env),
      });
    } catch {
      context.error("Gallery API server configuration is missing or invalid.");
      return { status: 503, headers: { "Cache-Control": "no-store" }, jsonBody: { error: "The persistent gallery is not configured. Contact the operator." } };
    }
  }
  return handler(request, context);
}

async function cleanupPhotos() {
  configuration(process.env);
  await require("./photos").sweep(galleryTable(process.env), galleryMedia(process.env), Date.now(), photoSearchQueue(process.env));
}

module.exports = { gallery, configuration, clerkConfiguration, createAuthentication, cleanupPhotos };
