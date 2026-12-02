// Which team this computer works in, kept quiet at the foot of the sidebar: a small mark and the
// name, and a menu to switch. Only sessions started after a switch show to the new team. Creating,
// joining, inviting and leaving happen in the team window (TeamDialog).
import { CheckIcon, ChevronsUpDownIcon, PlusIcon, Settings2Icon, UsersRoundIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { t } from "~/i18n";
import { desktop, type TeamInfo } from "~/platform";
import { TeamDialog, TeamMark } from "./TeamDialog";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu";

// `onSetUp` (the Sharing settings) is kept for callers; the team window covers the setup now.
export function TeamSwitch(_props: { onSetUp?: () => void }) {
  const [list, setList] = useState<TeamInfo[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const show = (add: boolean) => {
    setAdding(add);
    setOpen(true);
  };
  const load = useCallback(
    () =>
      desktop()
        .teams()
        .catch(() => [] as TeamInfo[])
        .then((teams) => {
          setList(teams);
          return teams;
        }),
    [],
  );
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [load]);
  if (list === null) return null;
  const current = list.find((team) => team.current) ?? null;
  const dialog = <TeamDialog open={open} onOpenChange={setOpen} teams={list} onChanged={load} startAdding={adding} />;
  if (current === null) {
    return (
      <>
        <button type="button" onClick={() => show(false)} className="mx-2 mb-1 flex h-7 items-center gap-2 rounded-[var(--control-radius)] px-2 text-2xs text-sidebar-muted-foreground transition hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          <UsersRoundIcon className="size-3.5" /> {t("Work with a team")}
        </button>
        {dialog}
      </>
    );
  }
  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              data-team-chip
              title={t("Team: {name}", { name: current.name })}
              className="group mx-2 mb-1 flex h-7 min-w-0 items-center gap-2 rounded-[var(--control-radius)] px-2 text-left text-xs text-sidebar-muted-foreground transition hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-popup-open:bg-sidebar-row-hover"
            />
          }
        >
          <TeamMark name={current.name} />
          <span className="min-w-0 flex-1 truncate">
            <span className="text-sidebar-foreground/90">{current.name}</span>
            <span className="ms-1.5 text-2xs">{t("as {name}", { name: current.as })}</span>
          </span>
          <ChevronsUpDownIcon className="size-3.5 shrink-0 opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100" />
        </MenuTrigger>
        <MenuPopup align="start" side="top" className="min-w-60">
          <MenuGroup>
            <MenuGroupLabel>{t("Your teams")}</MenuGroupLabel>
            {list.map((team) => (
              <MenuItem
                key={team.id}
                onClick={async () => {
                  if (team.current) return show(false);
                  const result = await desktop().useTeam(team.id);
                  setNote(result.ok ? t("New sessions show to {name}", { name: team.name }) : result.message);
                  void load();
                }}
              >
                <TeamMark name={team.name} className="size-4 text-[9px]" />
                <span className="min-w-0 flex-1 truncate">{team.name}</span>
                <span className="shrink-0 text-2xs text-muted-foreground">{team.role === "owner" ? t("Owner") : t("Member")}</span>
                <CheckIcon className={team.current ? "size-3.5 shrink-0" : "invisible size-3.5 shrink-0"} aria-hidden />
              </MenuItem>
            ))}
          </MenuGroup>
          <MenuSeparator />
          <p role="status" className="max-w-64 px-2 py-1.5 text-2xs leading-relaxed text-muted-foreground">
            {note ?? t("New sessions show to the checked team. Running ones stay where they are.")}
          </p>
          <MenuSeparator />
          <MenuItem onClick={() => show(false)}>
            <Settings2Icon /> <span className="min-w-0 truncate">{t("Manage {team}", { team: current.name })}</span>
          </MenuItem>
          <MenuItem onClick={() => show(true)}>
            <PlusIcon /> {t("Join or create a team")}
          </MenuItem>
        </MenuPopup>
      </Menu>
      {dialog}
    </>
  );
}
