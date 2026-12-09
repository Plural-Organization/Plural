// The way back to the list on a phone, where one screen shows at a time. Nothing anywhere else.
import { ChevronLeftIcon } from "lucide-react";
import { createContext, use } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "./ui/button";

export const PhoneBack = createContext<(() => void) | null>(null);

export function BackButton({ className }: { className?: string }) {
  const back = use(PhoneBack);
  if (back === null) return null;
  return (
    <Button size="icon" variant="ghost" className={cn("no-drag -ms-2 size-10! shrink-0", className)} aria-label={t("Back")} onClick={back}>
      <ChevronLeftIcon className="size-6!" />
    </Button>
  );
}
