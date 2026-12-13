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
