import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const pairs = (css: string) => new Map([...css.matchAll(/--([\w-]+):\s*light-dark\((#\w{6}),\s*(#\w{6})\)/g)]
  .map(([, name, light, dark]) => [name, [light, dark]] as const));

test("the web and Android offer the same accent colors", () => {
  const kotlin = read("../android/app/src/main/java/online/iric/galleb/ui/theme/Appearance.kt").toLowerCase();
  for (const [, name, css] of read("../src/look.css").matchAll(/\.accent-swatch\[data-accent="(\w+)"\] \{([^}]*)\}/g)) {
    const [light, dark] = pairs(css).get("accent")!.map((color) => `0xff${color.slice(1)}`);
    assert.ok(kotlin.includes(`${name}(r.string.accent_${name}, ${light}, ${dark},`), name);
  }
});
