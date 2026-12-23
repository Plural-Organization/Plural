# ADR 0054: the window and the models come from their source

Status: accepted. Amends ADR 0034.

## Context

A conversation is summarized at a size that depends on the model's window (ADR 0034), so a wrong window is a wrong summary. Four things were wrong:

- Every session started at 128,000 tokens until its first full answer, and stayed there for any OpenAI-compatible service, whatever its model took. Gemini and DeepSeek models with a million tokens were summarized at 112,000.
- The app hid the context for Claude Code and Codex and showed the session's total in its place. Each step reads the conversation again, so the total passed 25 million in a session whose context never held more than 160,000.
- Before the provider's first count, only the conversation was estimated, without the system prompt and the tools, and Russian text at half of what it costs.
- The models offered were written into the code. One that came out today waited for a release.

## Decision

- **Who knows best is asked first:** the host's own setting; the provider, by its models endpoint or its CLI; then the public list at models.dev. If none knows, 128,000 is assumed (200,000 for Claude Code), `ContextView.window_known` is false, and the app says that it is assumed.
- **It is asked before the first call,** when a session opens, when its model changes and when a run starts. A long conversation moved to a smaller model is summarized before it is sent. A run never waits for the answer: one that is slow to come counts from a later step on, and a service that could not be reached is asked again after five minutes.
- **What a CLI said is kept** in `windows.json`, as Claude Code names the window only with an answer.
- **models.dev is read in the background** at most every six hours and kept in `models.json`, cut to the vendors Plural has presets for. A model missing from it makes the host look again, at most every ten minutes. Up to six models newer than the ones Plural was made with are offered after the default, which never changes by itself. Those under thirty days old are marked new.
- **An overflow that Claude Code or Codex reports** is an overflow for Plural too: it summarizes and tries once more. Claude Code's own compaction is off, so nothing else would.
- **The app shows what is in the context,** for every provider: how much, up to which point, and what fills it.

## Consequences

- The host makes a request to a third party. It is the same for everyone and names neither the person nor the project. `PLURAL_MODEL_REGISTRY=false` turns it off.
- The list is kept by volunteers. A wrong window costs an early summary, or an overflow that is summarized. A new model in the list may not run for an account or an old CLI, and the provider's error says so.
- OpenAI's own preset offers no new models by itself: later ones do not call tools over Chat Completions.

## Alternatives

- **A table in the code.** Wrong with the next model.
- **Only the vendors' own endpoints.** OpenAI's and xAI's do not say the window.
