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
- [ ] Desktop: same card above the composer, keyboard 1-4 to pick, Enter to send.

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
- [ ] Desktop: "Lend my agent" toggle in the session (picks a folder), incoming task card,
      runs it through a local session of their own and sends the report; crew shows teammates.
- [x] Web: shows helpers and delegations (the browser cannot run an agent, so it cannot lend one).

## 3. Visual pass

- [ ] Desktop: crew strip and details panel show people's agents next to sub-agents.
- [ ] Web: same, in its timeline.
