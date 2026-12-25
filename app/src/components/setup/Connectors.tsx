// Where the agent's own tools (MCP) live. Reaching sessions happens in Plural itself, not through other
// chat apps.
import { PlugIcon } from "lucide-react";
import { Page, Row, Section } from "./SettingsKit";

export function Connectors() {
  return (
    <Page title="Connectors" note="Tools the agent can use in your sessions.">
      <Section title="Tools for the agent">
        <Row
          media={
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.05] text-muted-foreground ring-1 ring-foreground/8">
              <PlugIcon className="size-4" />
            </span>
          }
          title="MCP servers"
          note="They belong to a project, and the ones with a key to every session here. Open a session, then Agent and Connections in its side panel, to add servers from the store."
        />
      </Section>
    </Page>
  );
}
