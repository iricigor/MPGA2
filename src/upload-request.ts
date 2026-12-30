/**
 * Sends a request like `fetch` does, and tells how many bytes of its body were sent so far, which `fetch` cannot.
 * Like the other requests of the gallery, it does not follow a redirect.
 */
export async function sendFile(
  url: string, { method = "GET", headers, body, signal }: RequestInit, onSent: (bytes: number) => void,
): Promise<Response> {
  signal?.throwIfAborted();
  const request = new XMLHttpRequest();
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      reject(signal!.reason);
      request.abort();
    };
    signal?.addEventListener("abort", abort);
    // The signal lives until the user signs out, and would keep the file in memory just as long.
    request.onloadend = () => signal?.removeEventListener("abort", abort);
    request.onload = () => resolve();
    request.onerror = () => reject(new TypeError("The connection was lost."));
    request.upload.onprogress = request.upload.onload = ({ loaded }) => onSent(loaded);
    request.open(method, url);
    new Headers(headers).forEach((value, name) => request.setRequestHeader(name, value));
    request.send(body as XMLHttpRequestBodyInit);
  });
  if (new URL(request.responseURL).href !== new URL(url, document.baseURI).href) throw new TypeError("The request was redirected.");
  return new Response(request.responseText || null, {
    status: request.status, headers: { "content-type": request.getResponseHeader("content-type") ?? "" },
  });
}
