import { inboxRequests, participantName, questionsFor, type InboxRequest, type PluginAsked, type QuestionView, type SessionState } from "@plural/client";

// What waits for the host lives in @plural/client, for this client and the terminal one; the web adds a plugin's question.
export type InboxItem = InboxRequest | { kind: "plugin"; id: string; ask: PluginAsked } | { kind: "question"; id: string; question: QuestionView };

export { inboxRequests as inboxItems, participantName as nameOf };

export function askItems(asks: PluginAsked[]): InboxItem[] {
  return asks.map((ask): InboxItem => ({ kind: "plugin", id: ask.ask_id, ask }));
}

// The agent's questions come first: a run is waiting on them.
export function questionItems(state: SessionState, meId: string | null): InboxItem[] {
  return questionsFor(state, meId).map((question): InboxItem => ({ kind: "question", id: question.id, question }));
}
