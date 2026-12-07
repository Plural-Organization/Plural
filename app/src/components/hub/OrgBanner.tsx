import type { Organization } from "@plural/client";
import { cn } from "~/lib/utils";

/** The organization's banner: its picture over its colour. */
export function OrgBanner({ look, className }: { look: Pick<Organization, "banner_color" | "banner_image">; className?: string }) {
  return <div aria-hidden className={cn("bg-cover bg-center", className)} style={{ backgroundColor: look.banner_color, backgroundImage: look.banner_image ? `url("${look.banner_image}")` : undefined }} />;
}
