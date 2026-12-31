import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { createRequire } from "node:module";
import { checkApiHealth, monitorApiHealth, showApiHealth, waitForApi } from "../src/api-health.ts";
import type { HealthResult } from "../src/api-health.ts";

const { health } = createRequire(import.meta.url)("../api/health.js");
const healthy = () => Response.json({ status: "ok" });

test("login warm-up survives navigation and reports failure without rejecting", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("Failed to fetch");
  });
  const result = await checkApiHealth(undefined, true);
  const [url, options] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, "/api/health");
  assert.equal(options.keepalive, true);
  assert.equal(options.credentials, "omit");
  assert.equal(result.alive, false);
  assert.match(result.message, /Failed to fetch/);
});

test("startup retries until health succeeds and cleans up its deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const responses = [new Response("", { status: 503 }), healthy()];
  const fetchMock = t.mock.method(globalThis, "fetch", async () => responses.shift()!);
  const result = waitForApi(new AbortController().signal);
  await setImmediate();
  assert.equal(fetchMock.mock.callCount(), 1);
  t.mock.timers.tick(1_000);
  await setImmediate();
  assert.deepEqual(await result, { alive: true, message: "API is alive" });
  t.mock.timers.tick(30_000);
  assert.equal(fetchMock.mock.callCount(), 2);
});

test("startup needs no request after a recent success, and doesn't wait for a recent check without an answer", { timeout: 5_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const fetchMock = t.mock.method(globalThis, "fetch", async () => healthy());
  const recent = { alive: true, message: "Recent check" };
  const never = new Promise<never>(() => {});
  const start = (check: Promise<HealthResult>) => waitForApi(new AbortController().signal, check);

  assert.deepEqual(await start(Promise.resolve(recent)), recent);
  assert.equal(fetchMock.mock.callCount(), 0);

  for (const check of [Promise.resolve({ ...recent, alive: false }), never]) {
    fetchMock.mock.resetCalls();
    assert.deepEqual(await start(check), { alive: true, message: "API is alive" });
    assert.equal(fetchMock.mock.callCount(), 1);
  }

  fetchMock.mock.mockImplementation(() => never);
  let answer = (_result: HealthResult): void => {};
  const result = start(new Promise((resolve) => { answer = resolve; }));
  await setImmediate();
  answer(recent);
  assert.deepEqual(await result, recent);
});

test("startup stops at exactly 30 seconds even with a pending request", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const fetchMock = t.mock.method(globalThis, "fetch", (_url, options) =>
    new Promise<Response>((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
    }),
  );
  let finished = false;
  const result = waitForApi(new AbortController().signal).then((value) => {
    finished = true;
    return value;
  });
  for (let second = 1; second <= 29; second++) {
    t.mock.timers.tick(1_000);
    await setImmediate();
  }
  assert.equal(finished, false);
  t.mock.timers.tick(1_000);
  await setImmediate();
  assert.equal((await result).alive, false);
  assert.equal(finished, true);
  const calls = fetchMock.mock.callCount();
  t.mock.timers.tick(30_000);
  assert.equal(fetchMock.mock.callCount(), calls);
});

test("startup takes the late answer of an earlier check and then stops the others", { timeout: 5_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const answers: ((response: Response) => void)[] = [];
  const fetchMock = t.mock.method(globalThis, "fetch", (_url, options) =>
    new Promise<Response>((resolve, reject) => {
      answers.push(resolve);
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
    }),
  );
  const result = waitForApi(new AbortController().signal);
  t.mock.timers.tick(5_999);
  await setImmediate();
  assert.equal(answers.length, 1);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(answers.length, 2);
  t.mock.timers.tick(1_000);
  answers[0](healthy());
  assert.deepEqual(await result, { alive: true, message: "API is alive" });
  assert.equal(fetchMock.mock.calls[1].arguments[1].signal.aborted, true);
  t.mock.timers.tick(30_000);
  assert.equal(answers.length, 2);
});

test("cancelling startup aborts the request and never retries", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const fetchMock = t.mock.method(globalThis, "fetch", (_url, options) =>
    new Promise<Response>((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
    }),
  );
  const controller = new AbortController();
  const result = waitForApi(controller.signal);
  const rejected = assert.rejects(result, { name: "AbortError" });
  controller.abort();
  await rejected;
  t.mock.timers.tick(60_000);
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(fetchMock.mock.calls[0].arguments[1].signal.aborted, true);
});

test("anonymous/demo polling stops after entry and resumes only when active and visible", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const document = new EventTarget();
  let hidden = false;
  let active = false;
  Object.defineProperty(document, "hidden", { get: () => hidden });
  Object.defineProperty(globalThis, "document", { configurable: true, value: document });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  const fetchMock = t.mock.method(globalThis, "fetch", async () => healthy());
  const stop = monitorApiHealth(() => {}, { shouldPoll: () => active });
  t.after(stop);
  await setImmediate();
  t.mock.timers.tick(60_000);
  await setImmediate();
  assert.equal(fetchMock.mock.callCount(), 1);
  active = true;
  t.mock.timers.tick(15_000);
  await setImmediate();
  assert.equal(fetchMock.mock.callCount(), 2);
  hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(60_000);
  await setImmediate();
  assert.equal(fetchMock.mock.callCount(), 2);
  hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  await setImmediate();
  assert.equal(fetchMock.mock.callCount(), 3);
  active = false;
  document.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(30_000);
  await setImmediate();
  assert.equal(fetchMock.mock.callCount(), 3);
  stop();
  active = true;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(fetchMock.mock.callCount(), 3);
});

test("public health returns only uncached liveness without request identity or storage", () => {
  assert.deepEqual(health(), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    jsonBody: { status: "ok" },
  });
});

test("checks immediately and every 15 seconds, recovering from failure", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const results: HealthResult[] = [];
  const responses = [healthy(), new Response("", { status: 503 }), healthy()];
  const fetchMock = t.mock.method(globalThis, "fetch", async () => responses.shift()!);
  const stop = monitorApiHealth((result) => results.push(result));
  t.after(stop);
  await setImmediate();
  assert.deepEqual(results.map((result) => result.alive), [true]);
  const [url, options] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, "/api/health");
  assert.equal(options.cache, "no-store");
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "error");

  t.mock.timers.tick(14_999);
  assert.equal(fetchMock.mock.callCount(), 1);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(results.map((result) => result.alive), [true, false]);
  assert.match(results[1].message, /503/);
  t.mock.timers.tick(15_000);
  await setImmediate();
  assert.deepEqual(results.map((result) => result.alive), [true, false, true]);
  stop();
  t.mock.timers.tick(30_000);
  assert.equal(fetchMock.mock.callCount(), 3);
});

test("rejects HTML fallbacks, malformed JSON, invalid contracts and network failures", async (t) => {
  const failures = [
    () => Promise.resolve(new Response("<html>fallback</html>")),
    () => Promise.resolve(new Response("{", { headers: { "Content-Type": "application/json" } })),
    () => Promise.resolve(Response.json({ status: "down" })),
    () => Promise.resolve(Response.json(null)),
    () => Promise.resolve(new Response(null, { status: 204 })),
    () => Promise.reject(new TypeError("Failed to fetch")),
  ];
  for (const fail of failures) {
    await t.test("reports unavailable", async (t) => {
      t.mock.method(globalThis, "fetch", fail);
      const results: HealthResult[] = [];
      const stop = monitorApiHealth((result) => results.push(result));
      t.after(stop);
      await setImmediate();
      assert.equal(results.length, 1);
      assert.equal(results[0].alive, false);
      assert.match(results[0].message, /^API is unavailable:/);
    });
  }
});

test("bounds a stalled request to five seconds and permits the next check", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const results: HealthResult[] = [];
  const fetchMock = t.mock.method(globalThis, "fetch", (_url, options) =>
    new Promise<Response>((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(options.signal.reason));
    }),
  );
  const stop = monitorApiHealth((result) => results.push(result));
  t.after(stop);
  t.mock.timers.tick(4_999);
  await setImmediate();
  assert.equal(results.length, 0);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(results[0].alive, false);
  assert.match(results[0].message, /timed out/);
  t.mock.timers.tick(10_000);
  assert.equal(fetchMock.mock.callCount(), 2);
  stop();
  await setImmediate();
  assert.equal(results.length, 1);
});

test("does not overlap requests or report a response after stopping", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  let complete!: (response: Response) => void;
  const fetchMock = t.mock.method(globalThis, "fetch", () =>
    new Promise<Response>((resolve) => { complete = resolve; }),
  );
  const results: HealthResult[] = [];
  const stop = monitorApiHealth((result) => results.push(result));
  t.after(stop);
  t.mock.timers.tick(30_000);
  assert.equal(fetchMock.mock.callCount(), 1);
  stop();
  complete(healthy());
  await setImmediate();
  assert.equal(results.length, 0);
  assert.equal(fetchMock.mock.calls[0].arguments[1].signal.aborted, true);
});

test("renders readable state and a one-second pulse, respecting reduced motion", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  let reducedMotion = false;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { matchMedia: () => ({ matches: reducedMotion }) },
  });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  const responses = [healthy(), new Response("", { status: 503 }), healthy()];
  t.mock.method(globalThis, "fetch", async () => responses.shift()!);
  const attributes = new Map<string, string>();
  const animations: KeyframeAnimationOptions[] = [];
  const indicator = {
    dataset: {},
    title: "",
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    animate: (_frames: Keyframe[], options: KeyframeAnimationOptions) => animations.push(options),
  };
  const stop = showApiHealth(indicator as unknown as HTMLElement);
  t.after(stop);
  await setImmediate();
  assert.equal(indicator.dataset.state, "alive");
  assert.equal(attributes.get("aria-label"), "API is alive");
  assert.equal(animations[0].duration, 1_000);
  t.mock.timers.tick(15_000);
  await setImmediate();
  assert.equal(indicator.dataset.state, "unavailable");
  assert.match(indicator.title, /503/);
  assert.equal(animations.length, 2);
  reducedMotion = true;
  t.mock.timers.tick(15_000);
  await setImmediate();
  assert.equal(indicator.dataset.state, "alive");
  assert.equal(animations.length, 2);
});
