/**
 * doi fork: turn any picture into a macOS-style app icon, like Apple's icon
 * template: a 1024×1024 canvas holding an 824×824 rounded square (corner
 * radius ≈ 22.5%), centred, with a soft drop shadow, the picture cropped to
 * fill it.
 */
export const ICON_CANVAS = 1024;
export const ICON_BODY = 824;
export const ICON_RADIUS = 185;

/** Where a w×h picture lands so it covers a square of `size`, centred. */
export function coverRect(
  width: number,
  height: number,
  size: number,
): { x: number; y: number; w: number; h: number } {
  const scale = Math.max(size / width, size / height);
  const w = width * scale;
  const h = height * scale;
  return { x: (size - w) / 2, y: (size - h) / 2, w, h };
}

/** Reads the picture through a same-origin blob, so the canvas stays exportable. */
async function loadImage(src: string): Promise<HTMLImageElement> {
  const response = await fetch(src);
  if (!response.ok) throw new Error("Could not read the image.");
  const url = URL.createObjectURL(await response.blob());
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Could not read the image."));
      image.src = url;
    });
  } finally {
    // The decoded image stays usable after its blob URL is revoked.
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function roundedSquare(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  radius: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + size, y, x + size, y + size, radius);
  ctx.arcTo(x + size, y + size, x, y + size, radius);
  ctx.arcTo(x, y + size, x, y, radius);
  ctx.arcTo(x, y, x + size, y, radius);
  ctx.closePath();
}

/** The picture at `src`, drawn into the icon template, as PNG bytes. */
export async function renderMacIcon(src: string): Promise<number[]> {
  const image = await loadImage(src);
  const canvas = document.createElement("canvas");
  canvas.width = ICON_CANVAS;
  canvas.height = ICON_CANVAS;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not draw the icon.");
  const offset = (ICON_CANVAS - ICON_BODY) / 2;

  // The shadow, cast by the rounded square.
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.32)";
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 12;
  roundedSquare(ctx, offset, offset, ICON_BODY, ICON_RADIUS);
  ctx.fillStyle = "#000";
  ctx.fill();
  ctx.restore();

  // The picture, cropped to fill the rounded square.
  ctx.save();
  roundedSquare(ctx, offset, offset, ICON_BODY, ICON_RADIUS);
  ctx.clip();
  const rect = coverRect(image.naturalWidth, image.naturalHeight, ICON_BODY);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, offset + rect.x, offset + rect.y, rect.w, rect.h);
  ctx.restore();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!blob) throw new Error("Could not draw the icon.");
  return Array.from(new Uint8Array(await blob.arrayBuffer()));
}
