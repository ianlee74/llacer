// What the user changed on a draft card (web/src/Markdown.tsx): parts made public, words kept
// private or marked as a person, org, place or tag, and changes on the Logged strip. Save sends
// them after "save"; a reply typed instead carries them too, so the next draft keeps them
// (src/agent/prompts.ts reads both).
import type { PrivatePart } from "./private-parts.ts";

/**
 * What a selection in the draft can be marked as: kept private, or a person, organization,
 * place or tag that llacer didn't pick up (it links or creates them when saving).
 */
export type MarkKind = "private" | "people" | "orgs" | "places" | "tag";
export interface Mark { kind: MarkKind; text: string }

export const MARK_WORDS: Record<MarkKind, string> = { private: "Keep private", people: "Person", orgs: "Organization", places: "Place", tag: "Tag" };

/** The heading a typed reply's card changes follow. */
export const CARD_CHANGES = "Changes I made on the draft card:";

export const quote = (text: string, max: number) => {
  const t = text.replace(/\s+/g, " ").trim();
  return `“${t.length > max ? `${t.slice(0, max)}…` : t}”`;
};

/**
 * The card's changes as sections ("Privacy changes:", "Link these:", then the Logged strip's
 * "Logged changes:" text), or "" when nothing changed. Parts are numbered from 1 in card order.
 */
export function cardChanges(parts: PrivatePart[], made: Set<number>, marks: Mark[], logged = ""): string {
  const privacy = [
    ...[...made].sort((a, b) => a - b).map((i) => `- Make part ${i + 1} public: ${quote(parts[i]?.text ?? "", 80)}`),
    ...marks.filter((m) => m.kind === "private").map((m) => `- Keep private: ${quote(m.text, 400)}`),
  ];
  const links = marks.filter((m) => m.kind !== "private").map((m) => `- ${MARK_WORDS[m.kind]}: ${quote(m.text, 120)}`);
  return [
    ...(privacy.length ? [`Privacy changes:\n${privacy.join("\n")}`] : []),
    ...(links.length ? [`Link these:\n${links.join("\n")}`] : []),
    ...(logged ? [logged] : []),
  ].join("\n\n");
}

/** "save", plus the card's changes. */
export function saveMessage(parts: PrivatePart[], made: Set<number>, marks: Mark[], logged = ""): string {
  const changes = cardChanges(parts, made, marks, logged);
  return changes ? `save\n\n${changes}` : "save";
}

/** A reply typed while the card has unsaved changes: the reply, then the changes. */
export function withCardChanges(text: string, changes: string): string {
  return changes ? `${text}\n\n${CARD_CHANGES}\n\n${changes}` : text;
}
