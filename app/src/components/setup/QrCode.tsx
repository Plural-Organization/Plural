// A QR code for a link the other device opens with its camera: dark on white whatever the theme, which every
// camera reads, with the quiet border the standard asks for.
import { encode } from "uqr";
import { t } from "~/i18n";

export function QrCode({ text, label }: { text: string; label: string }) {
  const { data, size } = encode(text, { ecc: "M", border: 2 });
  let path = "";
  data.forEach((row, y) => row.forEach((dark, x) => dark && (path += `M${x} ${y}h1v1h-1z`)));
  return (
    <svg role="img" aria-label={t(label)} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className="size-44 rounded-lg bg-white p-1">
      <path d={path} fill="#000" />
    </svg>
  );
}
