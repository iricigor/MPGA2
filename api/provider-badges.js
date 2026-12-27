function nameKey(user) {
  return [user.firstName, user.lastName].filter(Boolean).join(" ")
    .normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

function providerKey(user) {
  return [...new Set((user.externalAccounts ?? []).map((account) => account.provider)
    .filter((provider) => ["oauth_google", "oauth_microsoft"].includes(provider)))].sort().join(",");
}

async function reconcileProviderBadges(clerk) {
  const users = [];
  let totalCount;
  do {
    const page = await clerk.users.getUserList({ limit: 100, offset: users.length, orderBy: "+created_at" });
    totalCount = page.totalCount;
    if (!page.data.length && users.length < totalCount) throw new Error("Clerk user listing was incomplete.");
    users.push(...page.data);
  } while (users.length < totalCount);

  const groups = new Map();
  for (const user of users) {
    const name = nameKey(user);
    if (!name || !providerKey(user)) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(user);
  }
  const needed = new Set();
  for (const group of groups.values()) {
    if (new Set(group.map(providerKey)).size > 1) {
      for (const user of group) needed.add(user.id);
    }
  }
  let updated = 0;
  for (const user of users) {
    const providerBadgeNeeded = needed.has(user.id);
    if ((user.publicMetadata?.providerBadgeNeeded === true) === providerBadgeNeeded) continue;
    await clerk.users.updateUserMetadata(user.id, { publicMetadata: { providerBadgeNeeded } });
    updated++;
  }
  return { scanned: users.length, updated };
}

function createProviderBadgeWebhook({ clerk, verify, signingSecret }) {
  let pending = Promise.resolve();
  return async (request, context) => {
    let event;
    try {
      event = await verify(new Request(request.url, {
        method: "POST", headers: request.headers, body: await request.text(),
      }), { signingSecret });
    } catch {
      context.warn("Clerk provider-badge webhook verification failed.");
      return { status: 400, jsonBody: { error: "Invalid webhook signature or payload." } };
    }
    if (!["user.created", "user.updated", "user.deleted"].includes(event.type)) {
      return { status: 200, jsonBody: { ignored: true } };
    }
    // Re-read current users, not the event snapshot; metadata updates also emit user.updated.
    const update = pending.then(() => reconcileProviderBadges(clerk));
    // A failed delivery must not prevent subsequent deliveries from running.
    pending = update.catch(() => {});
    try {
      return { status: 200, jsonBody: await update };
    } catch {
      context.error("Clerk provider-badge reconciliation failed; the webhook must be retried.");
      return { status: 500, jsonBody: { error: "Provider badges could not be updated. Retry this webhook." } };
    }
  };
}

let handler;
async function providerBadgeWebhook(request, context) {
  if (!handler) {
    const env = process.env;
    const prefix = env.GALLERY_ENVIRONMENT === "production" ? "sk_live_" : "sk_test_";
    if (!["production", "development", "local"].includes(env.GALLERY_ENVIRONMENT) ||
        !env.CLERK_SECRET_KEY?.startsWith(prefix) || !env.CLERK_WEBHOOK_SIGNING_SECRET) {
      context.error("Clerk provider-badge webhook configuration is missing or invalid.");
      return { status: 503, jsonBody: { error: "Provider-badge webhook is not configured." } };
    }
    const { createClerkClient } = require("@clerk/backend");
    const { verifyWebhook } = require("@clerk/backend/webhooks");
    handler = createProviderBadgeWebhook({
      clerk: createClerkClient({ secretKey: env.CLERK_SECRET_KEY }),
      verify: verifyWebhook,
      signingSecret: env.CLERK_WEBHOOK_SIGNING_SECRET,
    });
  }
  return handler(request, context);
}

module.exports = { reconcileProviderBadges, createProviderBadgeWebhook, providerBadgeWebhook };
