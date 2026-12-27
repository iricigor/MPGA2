/** Display choices kept in this browser. Storage can be blocked, in which case they last until reload. */
export function preference<T extends string>(name: string, allowed: readonly T[], fallback: T) {
  const key = `galleb.${name}`;
  let current = fallback;
  try {
    const saved = localStorage.getItem(key);
    current = allowed.find((value) => value === saved) ?? fallback;
  } catch {
    // Keep the default.
  }
  return {
    get value(): T { return current; },
    set value(next: T) {
      current = next;
      try {
        localStorage.setItem(key, next);
      } catch {
        // The choice still applies to this page.
      }
    },
  };
}