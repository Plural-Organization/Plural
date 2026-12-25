// The way from a link opened in a browser to the installed desktop app: in the dialogs a shared link lands on.
import { AppWindowIcon } from "lucide-react";
import { t } from "~/i18n";
import { handheld } from "~/lib/device";
import { DOWNLOAD_PAGE, linkForApp, type Opened } from "~/lib/openInApp";
import { shell } from "~/platform";
import { Button } from "./ui/button";

export function OpenInApp(opened: Opened) {
  const link = shell().kind === "browser" && !handheld() ? linkForApp(opened) : null;
  if (link === null) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <Button variant="outline" className="w-full" render={<a href={link} />}>
        <AppWindowIcon /> {t("Open in the Plural app")}
      </Button>
      {/* A browser does not say whether an app took the link. Apps before 0.4.15 do not take it. */}
      <p className="text-center text-2xs text-pretty text-muted-foreground">
        {t("Nothing opened?")}{" "}
        <a href={DOWNLOAD_PAGE} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
          {t("Install or update the app")}
        </a>
      </p>
    </div>
  );
}
