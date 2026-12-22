# ADR 0055: the room sees what runs in the background, and its end wakes the agent

Status: accepted.

## Context

A slow command moves to the background and the agent can start one there. Nobody in the room saw what was still running, and the agent learned that a build had ended only when somebody wrote to it.

## Decision

- **Commands left running are state of the session** (`SessionState.background`), so everyone sees them, also who joins later. Stopping one is for the host.
- **The end of one wakes the agent** once it is free, with the exit code and the end of the output. The prompt is marked `via: job`: nobody typed it.
- **It keeps the trust of the run that started it.** A guest's command that ends starts a run with the guest's limits.
- **It cannot go on for good.** Ten times in a row with nothing else in between; the last time the agent is told to say where things stand. What ends later is told after the next word of a person.
- **What a person stopped stays stopped,** whatever ends afterwards.

## Consequences

- A session can spend tokens with nobody writing in it, for work that somebody asked for.
- Commands do not outlive the host, so a restarted session has none.
