// Voice mode's pure parts for the orb's long-press and Explore following the conversation.
// No imports from .tsx files and erasable syntax only: the root test runner loads this directly.

/** How long the composer's orb is held before voice mode opens (a shorter press is a tap). */
export const LONG_PRESS_MS = 500;

/** A chip in llacer's reply: a topic, entry or date. */
export type FollowLink = { kind: string; id: string };

/** A link's identity: `kind/id`, so `topic/x` and `entry/x` are different targets. */
export const followKey = (l: FollowLink): string => `${l.kind}/${l.id}`;

/**
 * What Explore follows next in a reply as it streams in: its last link, unless that link was
 * already followed in this reply (`followed` holds keys). Earlier links that were never last
 * are skipped, and a followed one is never followed again, so later tokens don't drag the user
 * back after they've clicked elsewhere.
 */
export function nextFollow<L extends FollowLink>(links: readonly L[], followed: ReadonlySet<string>): L | null {
  const last = links.at(-1);
  return last && !followed.has(followKey(last)) ? last : null;
}
