import { cn } from "~/lib/utils";
import { useLook } from "~/state/profile";
import { Avatar, orbStyle } from "./chat/Timeline";

/** This person's own avatar: their photo, the orb they chose, or the one their name gives. */
export function MyAvatar({ seed, className }: { seed: string; className?: string }) {
  const look = useLook();
  if (look.kind === "photo") {
    return <img src={look.data} alt="" className={cn("inline-block size-5 shrink-0 rounded-full object-cover shadow-[0_1px_2px_rgb(0_0_0/30%)] ring-1 ring-white/15", className)} />;
  }
  if (look.kind === "orb") {
    return <span aria-hidden className={cn("inline-block size-5 shrink-0 rounded-full shadow-[inset_0_1px_1px_rgb(255_255_255/45%),0_1px_2px_rgb(0_0_0/30%)]", className)} style={orbStyle(look.index)} />;
  }
  return <Avatar name={seed} className={className} />;
}
