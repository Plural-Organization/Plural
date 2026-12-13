// Dev only, for `?tour`: a signed-in account and two organizations, so the workspace and its tour can be looked at
// in a browser with no engine and no hub behind it. Nothing here is sent anywhere; picking a demo organization
// asks the hub, which does not know it, and shows that organization empty.
import type { OrganizationView } from "@plural/client";
import type { Account } from "~/platform";
import type { Polled } from "~/state/hub";

export const DEMO_ACCOUNT: Account = { linked: true, email: "demo@plural.dev", expiresAt: null };

function org(id: string, name: string, color: string): OrganizationView {
  return {
    me: { about: null, account_id: "demo", agent_writes_context: false, avatar: null, billing_role: "owner", invite_id: null, joined_at: "2026-12-01T00:00:00Z", name: "Demo", organization_id: id, pronouns: null, role: "owner", seat_status: "active" },
    organization: { banner_color: color, banner_image: null, created_at: "2026-12-01T00:00:00Z", description: null, entitlements: {}, id, logo: null, name, plan: "free", trial_ends_at: null, trial_started_at: null },
  } as unknown as OrganizationView;
}

export const DEMO_ORGANIZATIONS: Polled<OrganizationView[]> = {
  data: [org("demo-acme", "Acme", "#7c5cff"), org("demo-orbit", "Orbit Labs", "#20b486")],
  error: null,
  refresh: () => {},
};
