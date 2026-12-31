// Runs in the browser before the page itself. It records the requests to the API, and drops generated photos on an album.
{
  const finished = [];
  const active = new Set();
  let sent = 0;
  const begin = (method, address, bytes = 0) => {
    const { pathname, search } = new URL(address, location.href);
    const call = { at: Date.now(), method, path: pathname + search, bytes, sent: 0 };
    active.add(call);
    return call;
  };
  const end = (call, status, answer) => {
    active.delete(call);
    sent += call.sent;
    finished.push({ ...call, ms: Date.now() - call.at, status, ...(answer && { answer: answer.slice(0, 300) }) });
  };

  const fetchNow = window.fetch;
  window.fetch = async (input, options = {}) => {
    const call = begin(options.method ?? "GET", input);
    try {
      const response = await fetchNow(input, options);
      end(call, response.status, response.ok ? "" : await response.clone().text());
      return response;
    } catch (error) {
      end(call, 0, String(error));
      throw error;
    }
  };

  // Photos are sent like this, because fetch can't tell how much has been sent.
  const requests = new WeakMap();
  const { open, send } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (method, address, ...rest) {
    requests.set(this, [method, address]);
    return open.call(this, method, address, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const call = begin(...requests.get(this), body?.size ?? body?.byteLength);
    call.isPhoto = true;
    this.upload.addEventListener("progress", ({ loaded }) => { call.sent = loaded; });
    let why = "";
    for (const reason of ["error", "timeout", "abort"]) this.addEventListener(reason, () => { why = reason; });
    this.addEventListener("loadend", () => end(call, this.status, why || (this.status < 400 ? "" : String(this.response ?? ""))));
    return send.call(this, body);
  };

  // Times count from the last click, or from the start of the page.
  let clicked = 0;
  addEventListener("click", ({ timeStamp }) => { clicked = timeStamp; }, true);
  const isInWindow = (element) => {
    const { top, bottom, left, right, width } = element.getBoundingClientRect();
    return width > 0 && bottom > 0 && top < innerHeight && right > 0 && left < innerWidth;
  };

  const bases = new Map();
  window.loadTest = {
    person: window.loadTestPerson,

    /** The requests that ended since the last time, and what is under way. */
    take: () => ({
      at: Date.now(),
      uploading: [...active].filter(({ isPhoto }) => isPhoto).length,
      waiting: [...active].filter(({ isPhoto }) => !isPhoto).length,
      sent: sent + [...active].reduce((sum, call) => sum + call.sent, 0),
      calls: finished.splice(0),
    }),

    /**
     * Waits until all photos on the screen are visible, or the opened photo is sharp. `title` is the heading of the page.
     * An opened photo is its enlarged thumbnail at first.
     */
    shown: ({ title = "", opened = false, fromNow = false, limit = 60_000 } = {}) => new Promise((resolve) => {
      const measured = {};
      if (fromNow) clicked = performance.now();
      const look = () => {
        const now = Math.round(performance.now() - clicked);
        const isHere = document.querySelector(".gallery-content h1")?.textContent.includes(title);
        const tiles = isHere ? [...document.querySelectorAll(".gallery-content .photo-grid [data-photo-id]")].filter(isInWindow) : [];
        const missing = tiles.filter((tile) => !tile.querySelector("img")?.naturalWidth).length;
        const shows = (kind) => [...document.querySelectorAll(`dialog.viewer[open] ${kind}`)].some((image) => image.naturalWidth && isInWindow(image));
        const isSharp = shows(".viewer-image:not(.is-waiting)");
        if (tiles.length) measured.places ??= now;
        if (missing < tiles.length) measured.first ??= now;
        if (tiles.length && !missing) measured.all ??= now;
        if (isSharp || shows(".viewer-ghost")) measured.opened ??= now;
        if (isSharp) measured.sharp ??= now;
        const isEmpty = Boolean(isHere && document.querySelector(".gallery-content .drop-area"));
        if (now > limit || isEmpty || (opened ? isSharp : measured.all !== undefined)) {
          const { opened: visible, sharp } = measured;
          resolve({ ...(opened ? { opened: visible, sharp, missing: Number(!isSharp) } : { ...measured, photos: tiles.length, missing }), isEmpty });
        }
        else requestAnimationFrame(look);
      };
      look();
    }),

    /** Drops copies of the base photos. Each copy gets its own date, and so its own fingerprint. */
    async drop(selector, photos) {
      const transfer = new DataTransfer();
      for (const { name, base, at, date } of photos) {
        if (!bases.has(base)) bases.set(base, await (await fetchNow(`/load-test/photos/${base}`)).blob());
        const photo = bases.get(base);
        // Windows doesn't know the type of HEIC files.
        transfer.items.add(new File([photo.slice(0, at), date, photo.slice(at + date.length)], name,
          { type: name.endsWith(".jpg") ? "image/jpeg" : "", lastModified: Date.UTC(2026, 11, 1) }));
      }
      document.querySelector(selector).dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    },
  };
}
