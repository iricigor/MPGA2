import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const pairs = (css: string) => new Map([...css.matchAll(/--([\w-]+):\s*light-dark\((#\w{6}),\s*(#\w{6})\)/g)]
  .map(([, name, light, dark]) => [name, [light, dark]] as const));

const luminance = (color: string) => [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16) / 255)
  .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
const contrast = (a: string, b: string) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

test("every accent stays readable on every surface in both themes", () => {
  const base = pairs(read("../src/gallery.css"));
  const blocks = [...read("../src/look.css").matchAll(/\.accent-swatch\[data-accent="(\w+)"\] \{([^}]*)\}/g)];
  assert.equal(blocks.length, 6);
  for (const [, name, css] of blocks) {
    const accent = pairs(css);
    for (const theme of [0, 1]) {
      for (const color of ["accent", "accent-hover"]) {
        for (const surface of ["page", "surface", "subtle"]) {
          assert.ok(contrast(accent.get(color)![theme], base.get(surface)![theme]) >= 4.5, `${name} ${color} on ${surface} ${theme}`);
        }
        assert.ok(contrast(accent.get(color)![theme], accent.get("on-accent")![theme]) >= 4.5, `text on ${name} ${color} ${theme}`);
      }
    }
  }
});

test("the web and Android offer the same accent colors", () => {
  const kotlin = read("../android/app/src/main/java/online/iric/galleb/ui/theme/Appearance.kt").toLowerCase();
  for (const [, name, css] of read("../src/look.css").matchAll(/\.accent-swatch\[data-accent="(\w+)"\] \{([^}]*)\}/g)) {
    const [light, dark] = pairs(css).get("accent")!.map((color) => `0xff${color.slice(1)}`);
    assert.ok(kotlin.includes(`${name}(r.string.accent_${name}, ${light}, ${dark},`), name);
  }
});
