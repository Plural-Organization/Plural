# Plan: the agent asks people, and teammates' agents work as sub-agents

Branch `feat/teammate-agents` (core, client, web); the desktop app picks it up on `feat/desktop-gui`.
Status markers: [ ] to do, [x] done, [~] in progress.

## 1. Human in the loop: the agent asks, a person answers

Like Claude's AskUserQuestion. The agent stops mid-run, asks one to four questions with two to
four options each (or a typed answer), and continues with what the person chose.

- [x] Models: `QuestionOption`, `QuestionItem`, `QuestionView` (id, asked_of, items, asked_at,
      run_id); `SessionState.questions`.
- [x] Events: `question.asked` (logged, everyone sees it), `question.answered` (answers, who,
      or `skipped`).
- [x] Command: `question.answer` (question_id, answers per item, or skip). The person the run
      belongs to answers; the host may answer any.
- [x] Reducer + visibility; questions close when their run ends or the person leaves.
- [x] Agent tool `ask_user`: schema with items/options/multi_select, waits on a future the actor
      resolves, cancels with the run, times out after 30 minutes with a note to the agent.
- [x] Prompt line: when to ask (a real choice the person owns), when not (anything it can find out).
- [x] Tests: unit (reducer, command rules), harness (tool waits, answer flows back, abort).
- [x] Schema + TS types + fixtures + docs/protocol.md.
- [x] Client: reduce.ts + feed item; `client` tests.
- [x] Web: question card in the timeline (options, multi-select, Other, Skip).
- [x] Desktop: same card above the composer, keyboard 1-4 to pick, Enter to send.

## 2. Teammates as sub-agents

A participant offers their own agent (their Claude Code, their keys, their computer). The host's
agent can hand them a task the way it hands one to `explore`; their app runs it locally and the
report comes back as the tool result.

- [x] Models: `HelperView` (participant_id, name, agent label, since), `DelegationView`
      (id, to, name, task, status waiting|working, requested_at); state `helpers`, `delegations`.
- [x] Events: `helper.changed`, `delegation.requested`, `delegation.accepted`,
      `delegation.finished` (done|declined|failed|cancelled|expired, report size, error).
- [x] Commands: `helper.set`, `delegation.accept`, `delegation.progress` (a live line, not
      logged), `delegation.finish` (report or error), `delegation.decline`. Only the person a
      task went to may accept, report or decline it.
- [x] Agent tool `teammate`: person (enum of offered helpers), task; streams their progress into
      the tool's live output; cancels with the run; waits up to 30 minutes.
- [x] Policy: a task leaves this computer for someone else's, so it asks the host unless the
      policy allows `teammate`.
- [x] Tests, schema, TS, fixtures, docs.
- [x] Desktop: "Lend my agent" toggle in the session (picks a folder), incoming task card,
      runs it through a local session of their own and sends the report; crew shows teammates.
- [x] Web: shows helpers and delegations (the browser cannot run an agent, so it cannot lend one).

## 3. Visual pass

- [x] Desktop: crew strip and details panel show people's agents next to sub-agents.
- [x] Web: same, in its timeline.

## 4. Sessions talk to sessions

A team has many sessions: Aigerim's on the frontend repo, Tamirlan's on the backend. The agent in
one asks the agent in another, which answers from its own repo and history (or does the work, with
its own host approving changes). Nobody has to sit in the other room.

- [x] Receiving side: `peer.ask` from a team member's connection (text, the asking session's
      repo); `peer.asked` / `peer.resolved` / `peer.answered`; `SessionState.peer_requests`.
      `briefing_sharing` decides: off refuses, ask waits for `peer.decide`, team lets it in.
      Allowed, it becomes a guest prompt in that session; its last message goes back.
- [x] Asking side: agent tool `ask_session` (asks the host by default): lists the team's other
      sessions, joins one with a team proof, sends the ask, streams its steps, returns the answer.
- [x] Tests (two team hosts through a relay), schema, TS, fixtures, docs.
- [ ] Desktop + web: the incoming ask in the host's inbox; the answer in the timeline as that
      session answering.

## 5. Which team you are in

- [ ] Desktop: the current team in the sidebar, quiet (a small mark and name above the account),
      a menu to switch teams or see members and their sessions.
