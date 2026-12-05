# Plural 0.3.1 — QA + UX audit (consolidated)

main @ 7145cd5 · 2026-12-01 · 9 agent reports (onboarding, host-room, a11y, multiuser, chaos, visual, tui, handover, parity).
Method: each agent ran its own local host (demo agent or Codex CLI), drove the web client with headless Chrome
(Playwright) and the terminal client with OpenTUI `testRender`. Full reports, repros and screenshots:
`/private/tmp/claude-502/-Users-Lazynx--claude-spares-spare-Ch9Udm/34b8e41e-7a87-4fd5-adac-ca18129ceb13/scratchpad/qa/reports/`
(IDs below: ON onboarding, A a11y, M multiuser, C chaos, V visual, T tui, H handover, P parity, HR host-room).

## Verdict

The safety core holds: write/exec wait for the host, a session rule never waves a guest's call through, an approver
can't approve their own run, no XSS from any input tried, reconnect after a host restart works. What fails is
**trust in what the screen says**: the first prompt silently goes nowhere, Esc kills runs, messages vanish on
reconnect, error copy names the wrong cause, and nobody can see who holds power. 0.3.1 fixed none of the 0.2.31
onboarding/a11y findings that were re-checked.

## P0 — fix before the next release

| # | Issue | IDs | Where |
|---|---|---|---|
| 1 | **Esc in an empty composer aborts the agent's run**, no confirm, no undo. Natural way to leave the field to answer an approval; the next `y` lands in the composer. `/` Esc Esc does the same. Feed then lies: "rejected (timeout)". Verified in code. | A1, A2 | `web/src/components/Composer.tsx:167` → `RoomScreen.tsx:388` `run.abort`; `web/src/hooks/useHotkeys.ts` |
| 2 | **First prompt goes nowhere.** Default chat mode is @plrl, the tour says "Write here" to talk to the agent, a plain task is posted "to the team" and the agent stays Idle. No nudge. Found independently by 3 agents. | ON-2, V1, M12, P1 | `web/src/lib/onboarding.ts:37,57`, feed chat bubble |
| 3 | **Messages are lost.** While reconnecting, Enter clears the composer and the message is never delivered (`send` is fire-and-forget). A guest waiting at the door can type; the message dies with a raw `token required`. | C1, M1 | `Composer.tsx:97`, `web/src/hooks/useSession.ts:215` |
| 4 | **Copy names the wrong cause.** Host restart → "rejected (timeout)" + "Out of tokens or credit?". Any bad link → "Invites are single-use and expire after an hour" (room links are reusable). Forged token → raw "malformed or forged token". Dead host → a fully drawn fake room with invented settings, "Reconnecting…" forever. Waiting guest sees invented rules ("Open mode · agent answers all"). | C2, ON-3, ON-4, M2 | `src/plural/host/actor.py:533,549`, `Feed.tsx:250`, `useSession.ts:331`, `client/src/session.ts` |
| 5 | **Power is invisible / unsafe toggles.** Approvers have no badge, no menu toggle (slash command only), waiting copy says "waits for the host" even when an approver can answer. `/danger on` (TUI) switches with no confirm and no feed line; in danger mode guest write/exec run unasked and nobody is told. | H1–H4, T4, M14 | `web/src/components/side/People.tsx`, `ApprovalCard.tsx:92`, `core/policy/engine.py:64` |

## P1 — major UX

- **Edit approval shows no diff**: the card for `edit calc.py` shows only the file name, so the host approves a write (or a "for the session" rule) blind. Verified in code: the card renders `call.subject`; arguments sit in a collapsed block. (HR) `web/src/components/inbox/ApprovalCard.tsx:108-117`
- **Approval timeout is silent**: after ~2:30 the card vanishes with no warning, the feed shows red "rejected (timeout)" like a human reject; a blank "Runtime error:" followed (suspected, seen once). (HR)
- **Sub-agents on/off has no UI**: `agents.toggle` is in the protocol, no client sends it. Verified by search. (HR)
- **Identity & presence broken**: people who left stay in "In the room" (dimmed only); duplicate names get `#XXXX` suffixes shown inconsistently; rejoin creates a new identity and relabels old messages; TUI "PARTICIPANTS 2" lists 3 rows. (M5, M7, P3, C5, ON-15)
- **Late joiners see a different history order** than people who were there live. (M6)
- **Code mode (default) shows raw harness code** as each tool line: `Run_code(print(await edit(...)))`. Breaks the README "one line you can follow" promise. (P4)
- **Review mode is opaque**: your pending prompt shows as a ⚠ warning row in 3rd person, Queue says "empty" while proposals wait, rejection doesn't say whose prompt or why, no withdraw/edit. (M3, M4, M13)
- **Handover** (suspected, from code + ADR): "Hand over the host" offered in `--local`/team rooms where it can't work; guests never told the room is frozen; approvers silently reset; take-over dialog has no "Later". (H7, H8, H9)
- **TUI**: timers wrong ("expires in 0s" while waiting, "Wrangled for 39m 58s" for a few-minute run); `/help` can't scroll so keys are never visible below ~46 rows; raw `conflict:` / `pl_…` ids in copy; Chat apps tab has no visible focus; dialogs clip the command the user needs. (P2, T1, T3, T14, T2, T5)
- **Accessibility**: feed has no live region (screen reader hears nothing); tour claims `aria-modal` but has no focus trap and room hotkeys fire under it (`t` opens Trace on top); slash list isn't a combobox and **can't be clicked with a mouse**; `--dim` text 3.32:1, white-on-danger 4.35:1. (A5, A3, A4, A6, A7, A13–A17)
- **Onboarding**: landing never says "coding agent"; "Start a room" ends at `curl | sh` with no prerequisites or way back; tour is lost forever after one bad link or reload (`rememberName` before admission) and can't be reopened; tour says nothing about 0.3 concepts (code mode, approvers, "Whose agent"); host link asks for a name and discards it. (ON-6, ON-7, ON-8, ON-9, ON-10, ON-5)

## P2 — consistency & polish

- One vocabulary for both clients: "to the team" vs "to the room", "replies @plrl / prompts open" vs "Open mode / agent answers @plrl", "ask before changes" vs "Agent may: Ask". (P1, P6, P9)
- `--title` never shown; header shows "host-x's session" + raw ULID. (V2, C7, A21)
- Demo-agent notice tells browser guests to set `ANTHROPIC_API_KEY`; TUI says env vars while everything else says F2. (ON-11, T6)
- Mobile room: title truncated next to 4 unlabeled icons, placeholder cut exactly where it explains @plrl; tap targets 17–28px. (V3, V6, V7)
- Right panel: Agent card cut off at 1280x800, empty states as loud as active ones. (V4, V5)
- TUI below 100 cols: title runs into chips ("Pluralreplies @plrl"), mid-word cuts with no ellipsis. (T7, T8, T9)
- `plural-host --help`: 10 commands without description (incl. destructive `rm`); `--takeover` help ungrammatical. (P10, P11)
- Double period "Waits for the host's permission.."; reconnect noise lines; demo banner reposted on every restart. (H5, C4)
- Shown room id comes from the pasted URL, not the host (direct host ignores the path; join code is the secret — **not** a security issue). (ON-1, downgraded)

## Works (verified)

Guest exec still asks after "For the session"; approver rules enforced server-side; XSS through names, markdown,
links, code fences, shell output, file names — all inert; RTL/zero-width/Zalgo fine; auto-reconnect within ~15 s after
`--room` restart; typing indicator both ways; prompt history keeps the draft (web + TUI); settings/Trace/handover
confirm trap focus; no horizontal scroll at 375–1920 or 400% zoom; analytics off on localhost.

## Not covered

Host room beyond 2 Codex prompts: deny / approve-with-rule, refused call continuing, permission modes, settings
tiles, model switch, interrupt, trace, queue, sub-agent run. Secret masking (Codex refused to echo the fake key). Live handover grant/decline/`--takeover`, agent questions to people, Chat apps, my computers/pairing (needs an
account build), offline/slow network, 500-message perf, layout shift while streaming. Only one theme exists (dark).

## Suggested order

1. Esc → never destructive (A1/A2). One-line fix plus an explicit Stop control.
2. Composer clears only on successful send; disable while not connected/admitted (C1, M1).
3. First-prompt nudge + tour follows live chat mode (ON-2/V1).
4. Run-end / link / connect errors from real reason codes (C2, ON-3, ON-4, M2).
4a. Diff in the approval card (HR).
5. Power visibility: Host/Approver chips, approver toggle, "waits for X or Y", confirm + feed line for danger mode (H1–H4, T4, M14).
6. Presence + replay order (M5–M7, P3).
7. Human-readable code-mode tool lines (P4).
