/** A picture the person picked, cropped square and scaled to `size`, as a `data:` URL. */
export function squarePicture(file: File, size: number, type: "image/jpeg" | "image/webp" = "image/jpeg", quality = 0.9): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const side = Math.min(image.width, image.height);
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      canvas.getContext("2d")?.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size);
      URL.revokeObjectURL(url);
      // A browser that cannot write `type` answers with a PNG.
      resolve(canvas.toDataURL(type, quality));
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That file is not a picture."));
    };
    image.src = url;
  });
}

/** The most a logo may be, as the hub takes it. */
const LOGO_CHARS = 48_000;

export async function logoPicture(file: File): Promise<string> {
  const webp = await squarePicture(file, 128, "image/webp");
  // Where WebP cannot be written, the PNG answered instead may be too big for the hub.
  return webp.length <= LOGO_CHARS ? webp : squarePicture(file, 128, "image/jpeg", 0.85);
}

/** The raster type the bytes start with, or null. A tab opens a blob on this page's origin, so SVG, HTML and
 * anything unknown are never opened as a picture. */
export function imageType(data: Uint8Array): "image/png" | "image/jpeg" | "image/gif" | "image/webp" | null {
  const starts = (bytes: number[], at = 0) => bytes.every((byte, index) => data[at + index] === byte);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}
