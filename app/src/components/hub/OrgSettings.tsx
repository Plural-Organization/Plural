// The organization's settings in one window: who is in it, what its sessions share (pages, skills,
// connectors), Plural in the chat, and how it looks. Each section is the dialog that did that job
// on its own, shown in place.
import { BookMarkedIcon, BookOpenIcon, CreditCardIcon, PaletteIcon, PlugIcon, SparklesIcon, UsersIcon } from "lucide-react";
import type { OrganizationView, OrgMember } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { MembersDialog } from "../MembersDialog";
import { Dialog, DialogPopup, InlineDialogs } from "../ui/dialog";
import { AssistantDialog } from "./AssistantDialog";
import { ConnectorsDialog } from "./HubConnectors";
import { OrgFace } from "../OrgRail";
import { OrgStudio } from "./OrgStudio";
import { HubSkillsDialog } from "./HubSkillsDialog";

export type SettingsSection = "people" | "skills" | "connectors" | "plural" | "profile";

export function OrgSettings({ view, members, channels, section, onSection, onPages, onPlan, onInvite, onChanged, onLeft, onClose }: {
  view: OrganizationView;
  members: OrgMember[];
  channels: string[];
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  /** The pages have a window of their own: this opens it in place of the settings. */
  onPages: () => void;
  /** The plan is in the account's settings, beside those of the other organizations. */
  onPlan: () => void;
  onInvite: () => void;
  onChanged: () => void;
  onLeft: () => void;
  onClose: () => void;
}) {
  const organization = view.organization;
  const owner = view.me.role === "owner";
  const manages = owner || view.me.role === "admin";
  const items: { id: SettingsSection | "pages" | "plan"; label: string; icon: typeof UsersIcon }[] = [
    { id: "people", label: "People", icon: UsersIcon },
    { id: "pages", label: "Pages", icon: BookOpenIcon },
    { id: "skills", label: "Skills", icon: BookMarkedIcon },
    { id: "connectors", label: "Connectors", icon: PlugIcon },
    { id: "plural", label: "Plural in the chat", icon: SparklesIcon },
    ...(manages ? [{ id: "plan" as const, label: "Plan", icon: CreditCardIcon }] : []),
    ...(owner ? [{ id: "profile" as const, label: "Profile", icon: PaletteIcon }] : []),
  ];
  const shown = section === "profile" && !owner ? "people" : section;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="h-[min(46rem,calc(100dvh-4rem))] max-w-6xl overflow-hidden p-0" bottomStickOnMobile={false}>
        <div className="flex h-full min-h-0 phone:flex-col">
          <nav aria-label={t("Organization settings")} className="flex w-52 shrink-0 flex-col gap-0.5 border-e bg-sidebar p-3 phone:me-11 phone:w-auto phone:flex-row phone:gap-1 phone:overflow-x-auto phone:border-e-0 phone:[scrollbar-width:none]">
            <div className="mb-3 flex items-center gap-2 px-2 pt-1 phone:hidden">
              <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-lg text-xs font-semibold text-white" style={{ background: organization.banner_color }}>
                <OrgFace name={organization.name} logo={organization.logo} />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{organization.name}</span>
                <span className="block text-2xs text-muted-foreground">{t("Organization settings")}</span>
              </span>
            </div>
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-current={item.id === shown ? "page" : undefined}
                onClick={() => (item.id === "pages" ? onPages() : item.id === "plan" ? onPlan() : onSection(item.id))}
                className={cn("flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start text-sm transition hover:bg-accent phone:min-h-10 phone:shrink-0", item.id === shown ? "bg-accent font-medium" : "text-muted-foreground")}
              >
                <item.icon className="size-4" />
                {t(item.label)}
              </button>
            ))}
          </nav>
          <div className="flex min-h-0 min-w-0 flex-1 overflow-y-auto phone:border-t">
            {shown === "profile" ? (
              <OrgStudio embedded organization={organization} owner={owner} members={members} channels={channels} onSaved={onChanged} onDeleted={onLeft} onClose={onClose} />
            ) : (
              <div className="flex min-h-0 w-full justify-center p-2 pt-4">
                <InlineDialogs key={shown}>
                  {shown === "people" ? <MembersDialog view={view} members={members} onClose={onClose} onInvite={onInvite} onChanged={onChanged} onLeft={onLeft} /> : null}
                  {shown === "skills" ? <HubSkillsDialog at={{ level: "organization", organization: organization.id, may: manages }} onClose={onClose} /> : null}
                  {shown === "connectors" ? <ConnectorsDialog view={view} members={members} onClose={onClose} /> : null}
                  {shown === "plural" ? <AssistantDialog organization={organization.id} may={manages} onClose={onClose} /> : null}
                </InlineDialogs>
              </div>
            )}
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
