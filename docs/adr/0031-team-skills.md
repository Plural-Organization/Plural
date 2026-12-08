# ADR 0031: Team skills

Status: accepted (2026-12-08)

## Context

Stage 3.4 of the plan for organization context: a team writes down how it does things (deploys,
reviews, releases) once, and every agent in its rooms follows it. Skills already exist on one
computer, as SKILL.md folders in a project or a home directory. Rights follow the connectors
(open decision 4).

## Decision

- The hub keeps `TeamSkill`s at three levels: the organization's (owners and admins add them),
  a channel's (its creator and admins) and a room's own (its owner). Each is one SKILL.md: a
  name, a description of when to use it, and instructions.
- `GET /v1/channels/{c}/rooms/{r}/skills` gives a room the three levels together; a lower
  level's skill replaces a higher one of the same name. The room's owner turns off what it
  inherits (`PUT`/`DELETE …/skills-off/{skill}`); the room's own are removed, not turned off.
- The room's host asks every half minute and writes exactly those skills into a folder of its
  own, which the skill library reads after the project's skills and before the computer's. A
  project skill of the same name wins, since the code it sits in may need it. A team skill cannot
  be removed from the room's computer; it is turned off in Plural.

## Consequences

- A skill added to a channel reaches every room of the channel, new or running, within half a
  minute.
- Team skills are text only: a skill that needs scripts or other files stays in the repository.
- The real hub must add these routes before this works outside the fake.
