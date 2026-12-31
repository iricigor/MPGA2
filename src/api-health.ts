import { galleryOrigin } from "./api-origin.ts";

export interface HealthResult {
  alive: boolean;
  message: string;
}

export async function checkApiHealth(signal?: AbortSignal, keepalive = false, limit = 5_000): Promise<HealthResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), limit);
  try {
    const response = await fetch(`${galleryOrigin}/api/health`, {
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      keepalive,
      signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    });
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    if (!response.headers.get("content-type")?.includes("application/json")) {
      throw new Error("Expected a JSON health response");
    }
    const body: unknown = await response.json();
    if (
      typeof body !== "object" || body === null ||
      !("status" in body) || body.status !== "ok"
    ) {
      throw new Error("Invalid health response");
    }
    return { alive: true, message: "API is alive" };
  } catch (reason) {
    const detail = controller.signal.aborted ? "request timed out"
      : reason instanceof Error ? reason.message : "request failed";
    return { alive: false, message: `API is unavailable: ${detail}` };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Gives a cold HTTP host up to 30 seconds, without retrying authenticated requests.
 * If a `recent` check has succeeded, no other is needed. If it has no answer yet, the first success counts.
 *
 * After quiet minutes, Azure starts a server for the check and needs about 5 to 8 seconds. So a check isn't given up when
 * the next one starts: that one may get another new server and then has to wait just as long again.
 */
export async function waitForApi(signal: AbortSignal, recent?: Promise<HealthResult>): Promise<HealthResult> {
  const deadline = new AbortController();
  const timeout = setTimeout(() => deadline.abort(), 30_000);
  const combined = AbortSignal.any([signal, deadline.signal]);
  const pause = (ms: number) => new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      combined.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    combined.addEventListener("abort", finish, { once: true });
    if (combined.aborted) finish();
  });
  try {
    // Doesn't wait: without an answer yet, this is undefined.
    const known = recent && await Promise.race([recent, undefined]);
    if (known?.alive && !combined.aborted) return known;
    let succeed = (_result: HealthResult): void => {};
    const success = new Promise<HealthResult>((resolve) => { succeed = resolve; });
    const note = (result: HealthResult) => { if (result.alive) succeed(result); };
    void recent?.then(note);
    while (!combined.aborted) {
      const failed = checkApiHealth(combined, false, 30_000).then(note).then(() => pause(1_000));
      const result = await Promise.race([success, failed, pause(6_000)]);
      if (result && !combined.aborted) return result;
    }
    signal.throwIfAborted();
    return { alive: false, message: "The service did not start within 30 seconds. Please try again." };
  } finally {
    clearTimeout(timeout);
    deadline.abort();
  }
}

export interface HealthOptions {
  shouldPoll?: () => boolean;
  /** Gets every check as soon as it starts. */
  onCheck?: (check: Promise<HealthResult>) => void;
}

/** Checks once on entry; recurring checks are only needed for a visible API-backed gallery. */
export function monitorApiHealth(
  onResult: (result: HealthResult) => void,
  { shouldPoll = () => true, onCheck }: HealthOptions = {},
): () => void {
  let stopped = false;
  let pending: AbortController | undefined;
  const visible = () => typeof document === "undefined" || !document.hidden;

  async function check(): Promise<void> {
    if (stopped || pending || !visible()) return;
    const controller = new AbortController();
    pending = controller;
    try {
      const running = checkApiHealth(controller.signal);
      onCheck?.(running);
      const result = await running;
      if (!stopped && !controller.signal.aborted) onResult(result);
    } finally {
      pending = undefined;
    }
  }

  const poll = () => { if (shouldPoll()) void check(); };
  const onVisibility = () => {
    if (visible()) poll();
    else pending?.abort();
  };
  const interval = setInterval(poll, 15_000);
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
  void check();
  return () => {
    stopped = true;
    clearInterval(interval);
    pending?.abort();
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
  };
}

export function showApiHealth(indicator: HTMLElement, options?: HealthOptions): () => void {
  return monitorApiHealth((result) => renderApiHealth(indicator, result), options);
}

export function renderApiHealth(indicator: HTMLElement, { alive, message }: HealthResult): void {
  indicator.dataset.state = alive ? "alive" : "unavailable";
  indicator.title = message;
  indicator.setAttribute("aria-label", message);
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    indicator.animate(
      [
        { transform: "scale(1)", opacity: 1 },
        { transform: "scale(1.4)", opacity: 0.45 },
        { transform: "scale(1)", opacity: 1 },
      ],
      { duration: 1_000, easing: "ease-in-out" },
    );
  }
}
