import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";

const { reconcileProviderBadges, createProviderBadgeWebhook } = createRequire(import.meta.url)("../api/provider-badges.js");

function user(id: string, firstName: string, provider: string, needed = false) {
  return { id, firstName, lastName: "Example", externalAccounts: [{ provider }],
    publicMetadata: { providerBadgeNeeded: needed, retained: "value" } };
}

function fakeClerk(records: ReturnType<typeof user>[]) {
  const writes: string[] = [];
  const offsets: number[] = [];
  return {
    writes, offsets,
    users: {
      async getUserList({ limit, offset }: { limit: number; offset: number }) {
        offsets.push(offset);
        return { data: records.slice(offset, offset + limit), totalCount: records.length };
      },
      async updateUserMetadata(id: string, patch: { publicMetadata: { providerBadgeNeeded: boolean } }) {
        writes.push(id);
        Object.assign(records.find((record) => record.id === id)!.publicMetadata, patch.publicMetadata);
      },
    },
  };
}

test("flags matching normalized names only across different providers, preserving metadata", async () => {
  const records = [
    user("google", "  ADA  ", "oauth_google"),
    user("ms", "ada", "oauth_microsoft"),
    user("same1", "Bob", "oauth_google"),
    user("same2", "bob", "oauth_google"),
    user("unique", "Carol", "oauth_microsoft"),
    user("unknown", "Ada", "oauth_other"),
  ];
  const clerk = fakeClerk(records);
  assert.deepEqual(await reconcileProviderBadges(clerk), { scanned: 6, updated: 2 });
  assert.deepEqual(clerk.writes, ["google", "ms"]);
  assert.ok(records.every((record) => record.publicMetadata.retained === "value"));
  assert.deepEqual(await reconcileProviderBadges(clerk), { scanned: 6, updated: 0 });
  records.splice(1, 1);
  await reconcileProviderBadges(clerk);
  assert.equal(records[0].publicMetadata.providerBadgeNeeded, false);
});

test("reads all pages and skips empty names and identical linked provider sets", async () => {
  const records = Array.from({ length: 100 }, (_, i) => user(`user${i}`, `Name${i}`, "oauth_google"));
  records.push(user("match", "Name0", "oauth_microsoft"));
  const empty = user("empty", "", "oauth_microsoft");
  empty.lastName = "";
  records.push(empty);
  const linked = [user("linked1", "Linked", "oauth_google"), user("linked2", "Linked", "oauth_google")];
  linked.forEach((record) => record.externalAccounts.push({ provider: "oauth_microsoft" }));
  records.push(...linked);
  const clerk = fakeClerk(records);
  await reconcileProviderBadges(clerk);
  assert.deepEqual(clerk.offsets, [0, 100]);
  assert.deepEqual(clerk.writes, ["user0", "match"]);
});

test("verified user events reconcile current state and repeated metadata events do not loop", async () => {
  const clerk = fakeClerk([user("g", "Ada", "oauth_google"), user("m", "Ada", "oauth_microsoft")]);
  const raw = '{"type":"user.created"}';
  let eventType = "user.created";
  const handler = createProviderBadgeWebhook({
    clerk, signingSecret: "test-secret",
    verify: async (request: Request, options: { signingSecret: string }) => {
      assert.equal(await request.text(), raw);
      assert.equal(request.headers.get("svix-id"), "message");
      assert.equal(options.signingSecret, "test-secret");
      return { type: eventType };
    },
  });
  const request = () => new Request("https://example.com/api/clerk/webhook", {
    method: "POST", headers: { "svix-id": "message" }, body: raw,
  });
  const context = { error: assert.fail, warn: assert.fail };
  assert.equal((await handler(request(), context)).status, 200);
  eventType = "user.updated";
  assert.equal((await handler(request(), context)).jsonBody.updated, 0);
  eventType = "session.created";
  assert.equal((await handler(request(), context)).jsonBody.ignored, true);
  assert.deepEqual(clerk.writes, ["g", "m"]);
});

test("rejects unverified webhooks before touching users and reports retryable Clerk failures", async () => {
  const clerk = fakeClerk([]);
  const logs: string[] = [];
  const context = { warn: (message: string) => logs.push(message), error: (message: string) => logs.push(message) };
  const request = () => new Request("https://example.com/api/clerk/webhook", { method: "POST", body: "{}" });
  const invalid = createProviderBadgeWebhook({
    clerk, signingSecret: "test", verify: async () => { throw new Error("bad signature"); },
  });
  assert.equal((await invalid(request(), context)).status, 400);
  assert.deepEqual(clerk.offsets, []);
  let fail = true;
  const valid = createProviderBadgeWebhook({
    clerk: { users: { getUserList: async () => {
      if (fail) throw new Error("unavailable");
      return { data: [], totalCount: 0 };
    } } }, signingSecret: "test", verify: async () => ({ type: "user.deleted" }),
  });
  assert.equal((await valid(request(), context)).status, 500);
  fail = false;
  assert.equal((await valid(request(), context)).status, 200);
  assert.equal(logs.length, 2);
});

test("Clerk verifier accepts a signed raw body and rejects a tampered delivery", async () => {
  const { verifyWebhook } = createRequire(import.meta.url)("../api/node_modules/@clerk/backend/webhooks");
  const key = Buffer.from("provider-badge-webhook-test-key");
  const id = "msg_test";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({ type: "user.created", data: { id: "user_test" } });
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  const clerk = fakeClerk([]);
  const handler = createProviderBadgeWebhook({
    clerk, verify: verifyWebhook, signingSecret: `whsec_${key.toString("base64")}`,
  });
  const request = (payload: string) => new Request("https://example.com/api/clerk/webhook", {
    method: "POST", body: payload,
    headers: { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}` },
  });
  const warnings: string[] = [];
  const context = { error: assert.fail, warn: (message: string) => warnings.push(message) };
  assert.equal((await handler(request(body), context)).status, 200);
  assert.equal((await handler(request(body.replace("user_test", "user_other")), context)).status, 400);
  assert.deepEqual(clerk.offsets, [0]);
  assert.equal(warnings.length, 1);
});
