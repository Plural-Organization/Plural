import { CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";
import { t } from "~/i18n";
import { shell } from "~/platform";
import { Button } from "../ui/button";

/** A command or a prompt on a card with a copy button. */
export function CopyBox({ text, label, multiline = false }: { text: string; label: string; multiline?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2 rounded-xl bg-code px-3 py-2 font-mono text-2xs">
      {multiline ? <pre className="max-h-32 min-w-0 flex-1 overflow-y-auto font-[inherit] break-words whitespace-pre-wrap">{text}</pre> : <span className="min-w-0 flex-1 truncate py-0.5">{text}</span>}
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={t(label)}
        onClick={async () => {
          await shell().copy(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </Button>
    </div>
  );
}
