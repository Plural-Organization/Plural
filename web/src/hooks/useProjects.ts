import { useCallback, useEffect, useState } from "react";
import { computerRooms, computerSessions } from "../lib/daemon";
import { groupProjects, type ProjectGroup } from "../lib/projects";

const POLL_MS = 15_000;

// The folders this computer works in and their sessions, while the computer answers. `refresh` asks again at once,
// as after starting a room.
export function useProjects(ready: boolean): { projects: ProjectGroup[]; refresh: () => void } {
  const [projects, setProjects] = useState<ProjectGroup[]>([]);

  const refresh = useCallback(() => {
    void Promise.all([computerSessions(), computerRooms()])
      .then(([sessions, rooms]) => setProjects(groupProjects(sessions ?? [], rooms ?? [])))
      // The computer's own status says when it is away; a missed list waits for the next turn.
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!ready) {
      setProjects([]);
      return;
    }
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [ready, refresh]);

  return { projects, refresh };
}
