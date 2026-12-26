// The channel looked at last, so a page opened to talk to the team opens on it.
const KEY = "plural.desktop.channel";

export function rememberChannel(organization: string, channel: string, store: Pick<Storage, "setItem"> = localStorage): void {
  try {
    store.setItem(KEY, JSON.stringify([organization, channel]));
  } catch {
    // Only decides what opens first.
  }
}

/** The channel to open in an organization: the one looked at last while it is still there, else its first. */
export function channelToOpen(organization: string, channels: readonly { id: string }[], store: Pick<Storage, "getItem"> = localStorage): string | null {
  let last: unknown = null;
  try {
    const kept: unknown = JSON.parse(store.getItem(KEY) ?? "null");
    if (Array.isArray(kept) && kept[0] === organization) last = kept[1];
  } catch {
    // Nothing kept that reads.
  }
  return (channels.find((channel) => channel.id === last) ?? channels[0])?.id ?? null;
}
