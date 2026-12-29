import { galleryOrigin } from "./api-origin.ts";

export interface HealthResult {
  alive: boolean;
  message: string;
}

export async function checkApiHealth(signal?: AbortSignal, keepalive = false): Promise<HealthResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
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

/** Polls independently of Clerk, including on the anonymous/demo screen. */
export function monitorApiHealth(onResult: (result: HealthResult) => void): () => void {
  let stopped = false;
  let pending: AbortController | undefined;

  async function check(): Promise<void> {
    if (stopped || pending) return;
    const controller = new AbortController();
    pending = controller;
    const timeout = setTimeout(() => controller.abort(), 5_000);
    try {
      const response = await fetch(`${galleryOrigin}/api/health`, {
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal: controller.signal,
      });
      if (response.status !== 200) {
        throw new Error(`HTTP ${response.status}`);
      }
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
      if (!stopped) onResult({ alive: true, message: "API is alive" });
    } catch (reason) {
      if (!stopped) {
        const detail = controller.signal.aborted
          ? "request timed out"
          : reason instanceof Error ? reason.message : "request failed";
        onResult({ alive: false, message: `API is unavailable: ${detail}` });
      }
    } finally {
      clearTimeout(timeout);
      pending = undefined;
    }
  }

  const interval = setInterval(() => void check(), 15_000);
  void check();
  return () => {
    stopped = true;
    clearInterval(interval);
    pending?.abort();
  };
}

export function showApiHealth(indicator: HTMLElement): () => void {
  return monitorApiHealth(({ alive, message }) => {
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
  });
}
