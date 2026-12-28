import type { FaceArea } from "./face-areas.ts";

interface Look {
  readonly skin: string;
  readonly hair: string;
  readonly clothes: string;
  readonly longHair?: boolean;
}

/** Fictional people who appear in the drawn photos. */
export const looks = {
  Nora: { skin: "#f0c5a3", hair: "#7a3b1e", clothes: "#c8553d", longHair: true },
  Luka: { skin: "#d9a378", hair: "#2b2320", clothes: "#3d6fa8" },
  "Grandma Ida": { skin: "#f3d3bb", hair: "#e4e2df", clothes: "#7d5a96" },
} satisfies Record<string, Look>;

/** Somebody in a drawn photo: where the middle of the face is, and its radius relative to the shorter side. */
export type Figure = readonly [name: keyof typeof looks, x: number, y: number, radius: number];

/** Draws somebody from the head down to the lower edge of the photo. */
export function drawPerson([name, x, y, radius]: Figure, width: number, height: number): string {
  const { skin, hair, clothes, longHair }: Look = looks[name];
  const r = Math.round(radius * Math.min(width, height));
  const cx = Math.round(x * width);
  const cy = Math.round(y * height);
  const dot = (across: number, down: number, size: number, fill: string) =>
    `<circle cx="${cx + across * r}" cy="${cy + down * r}" r="${size * r}" fill="${fill}"/>`;
  return (longHair ? `<path d="M${cx - 1.2 * r} ${cy - 0.2 * r} V${cy + 1.7 * r} H${cx + 1.2 * r} V${cy - 0.2 * r}Z" fill="${hair}"/>` : "") +
    `<path d="M${cx - 1.8 * r} ${height} V${cy + 2.6 * r} Q${cx - 1.7 * r} ${cy + 1.3 * r} ${cx} ${cy + 1.2 * r} ` +
    `Q${cx + 1.7 * r} ${cy + 1.3 * r} ${cx + 1.8 * r} ${cy + 2.6 * r} V${height}Z" fill="${clothes}"/>` +
    dot(0, -0.2, 1.2, hair) + dot(0, 0.1, 1, skin) + dot(-0.35, 0, 0.1, "#2b2320") + dot(0.35, 0, 0.1, "#2b2320") +
    `<path d="M${cx - 0.4 * r} ${cy + 0.45 * r} Q${cx} ${cy + 0.85 * r} ${cx + 0.4 * r} ${cy + 0.45 * r}" ` +
    `fill="none" stroke="#2b2320" stroke-width="${0.1 * r}" stroke-linecap="round"/>`;
}

/** The part of the photo that shows the face and the hair. */
export function faceOf([, x, y, radius]: Figure, width: number, height: number): FaceArea {
  const r = radius * Math.min(width, height);
  return { x: x - 1.35 * r / width, y: y - 1.5 * r / height, width: 2.7 * r / width, height: 2.8 * r / height };
}
