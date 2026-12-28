export type Size = { width: number; height: number };
export type Point = { x: number; y: number };
export type Area = Point & Size;
export type Colors = { brightness: number; contrast: number; saturation: number };
export type PhotoEdit = Colors & { turns: number; angle: number; crop: Area };
export type EditPlan = Size & { size: Size; region: Size & { left: number; top: number }; origin: Point; stepRight: Point; stepDown: Point };

export const maxAngle: number;
export const minCrop: number;
export const previewSide: number;
export const noEdit: Readonly<PhotoEdit>;
export function tidyArea(area: Area): Area;
export function sameArea(a: Area, b: Area): boolean;
export function sameEdit(a: PhotoEdit | null, b: PhotoEdit | null): boolean;
export function turnRight(edit: PhotoEdit): PhotoEdit;
export function frameSize(photo: Size, edit: Pick<PhotoEdit, "turns" | "angle">): Size;
export function resultSize(photo: Size, edit: PhotoEdit, longest?: number): Size & { scale: number };
export function sourcePoint(photo: Size, edit: PhotoEdit, point: Point): Point;
export function shownPoint(photo: Size, edit: PhotoEdit, point: Point): Point;
export function shownArea(photo: Size, edit: PhotoEdit | null, area: Area): Area | null;
export function sourceArea(photo: Size, edit: PhotoEdit | null, area: Area): Area;
export function colorMatrix(colors: Colors): { rows: number[][]; offset: number };
export function applyColors<T extends Uint8ClampedArray>(pixels: T, colors: Colors): T;
export function autoColors(pixels: ArrayLike<number>): Colors;
export function planEdit(photo: Size, edit: PhotoEdit, options?: {
  stored?: Size; place?: (point: Point) => Point; longest?: number;
}): EditPlan;
export function drawEdit(plan: EditPlan, edit: PhotoEdit, data: ArrayLike<number>, channels: number): Uint8ClampedArray<ArrayBuffer>;
