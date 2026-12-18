# ADR 0034: compaction at a set size, from the cache, and in a pause

Status: accepted. Amends ADR 0012.

## Context

Every model call reads the whole conversation again. Prompt caching makes that read cheap per token, but not free. A host's log from December 2026 had 212 model calls on a model with a 1M-token window. Three quarters of what they cost came from calls whose conversation was over 100k tokens, and the largest was 438k. The threshold was the window less `PLURAL_COMPACT_RESERVE`, about 984k. So nothing compacted on its own: the one compaction in the log was manual.

Three costs made that worse:

- **The summary request missed the cache.** ADR 0012 asks for the summary in a request of its own, with a different system prompt and the history written out as text. That request shares no prefix with the agent's, so the provider writes all of it to the cache again: 94k tokens for a 199k conversation.
- **The agent's own request is cheaper to summarize from.** ADR 0012 left that shape because it sends every tool result whole. Those results are already in the cache, so sending them costs a cache read at a tenth of the input price. A summary from them also sees what the agent saw.
- **A quiet room loses its cache.** When people come back after the cache has lapsed, the first call writes the whole conversation to the cache again. In the same log that was 12% of the cost.

Claude Code compacts at a size set per model (`autoCompactWindow`, at least 100k), well below a 1M window. It also compacts a conversation of at least 200k (at least 100k when configured) shortly before its one-hour cache lapses.

## Decision

- **Compact at a set size.** The conversation is summarized at `PLURAL_COMPACT_AT` (160000, at least 100000) or at the window less the reserve, whichever is smaller. A small window still compacts at its own limit.
- **Summarize from the cache.** Without a fast model, the summary is asked of the main model with the agent's own request plus one last message asking for the checkpoint. It shares the cached prefix, sees the tool results whole, and carries over an earlier summary that opens the conversation. If that answer has no summary or calls a tool, the separate request of ADR 0012 is the fallback. With a fast model, the fast model writes it as before: a cold request on a small model costs about what a cached one on the main model does.
- **Compact in a pause.** When a run ends with a conversation of at least `PLURAL_IDLE_COMPACT_AT` tokens (100000; a smaller value is raised to it, `0` turns this off), the host plans a compaction at 90% of the provider's cache life. A new run replans it, and an idle compaction does not plan another.
  - The compaction runs like a manual one under the host's provenance, so the room watches it.
  - A prompt sent meanwhile waits in the queue and runs right after it. Cancelling the compaction instead would drop the queue.
  - Only a provider that reports a cache life of at least 30 minutes takes part, because a five-minute cache lapses in a coffee break. Claude Code reports it from the cache writes in its usage (`ephemeral_1h_input_tokens`). The Anthropic API adapter writes five-minute entries, and Codex reports nothing, so neither compacts in a pause.

## Consequences

- A long session on a large-window model now costs what one on a 200k window does. The price is a summary in place of older turns past 160k, which the eval task `long_notes` measures: decisions spread over ten long notes, where later notes override earlier ones.
- A summary from the cache costs a cache read of the conversation and the summary's output tokens. The old request cost a full cache write of the written-out history.
- A compaction in a pause spends tokens even when nobody comes back.

## Amendment (December 2026): 400k, a larger tail, and a tagged summary

At 160k people lost work they still needed: the room compacted about every hour of steady tool use and kept only 20k tokens as they were. Logs also showed a worse fault. A second compaction in a room sometimes stored the model's reply to the room as the summary, because a reply without `<summary>` tags was taken whole. Every earlier summary was lost with it.

- `PLURAL_COMPACT_AT` is now 400000, the size Claude Code is commonly set to compact at, and `PLURAL_COMPACT_KEEP` is 48000.
- `PLURAL_IDLE_COMPACT_AT` is now 200000, Claude Code's own default for a compaction in a pause.
- A summary or briefing must be inside its tag. An answer without it fails that attempt, and the separate request, which is given the earlier summary in `<previous_summary>`, writes it instead.
- Plural starts Claude Code with `DISABLE_AUTO_COMPACT=1`. Plural owns the conversation and its summaries; a compaction inside Claude Code would put the two copies out of step.
- The context meter measures against the compaction point, not the model's window, so it shows how close the next summary is.
