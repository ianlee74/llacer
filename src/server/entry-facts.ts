// What an entry's card in the chat shows (web/src/JournalCard.tsx): when it happened, when it was
// written, what kind it is and what it's linked to. Sent with the tool call that saved it
// (tool-events.ts), and again on request for turns stored without it (GET /api/refs).
import { localIso, normalizeDate } from "../core/time.ts";
import { addenda } from "../core/vault.ts";
import type { VaultReader } from "../core/union.ts";
import type { EntryMeta } from "../core/types.ts";
import type { EntryFacts, RefsResponse } from "../shared/api.ts";

type Topics = Pick<VaultReader, "getTopic">;
type Linked = Pick<EntryMeta, "project" | "people" | "topics">;

/** Titles of what an entry is about, people first: at most four. */
function links(vault: Topics, m: Partial<Linked>): string[] | undefined {
  const slugs = [...new Set([...(m.people ?? []), ...(m.project ? [m.project] : []), ...(m.topics ?? [])])];
  const titles = slugs.flatMap((s) => vault.getTopic(s)?.meta.title ?? []).slice(0, 4);
  return titles.length ? titles : undefined;
}

export function entryFacts(vault: Topics, m: EntryMeta): EntryFacts {
  const parts = Object.keys(m.private_parts ?? {}).length;
  return {
    type: m.type, occurred: m.occurred, precision: m.occurred_precision, created: m.created,
    links: links(vault, m), parts: parts || undefined,
  };
}

/** A private entry saved while locked can't be read back, so its facts come from the call that saved it. */
export function factsFromCall(vault: Topics, args: any): EntryFacts {
  const now = localIso();
  let occurred = now;
  try {
    if (args.occurred) occurred = normalizeDate(String(args.occurred));
  } catch { /* the call would have failed */ }
  return { type: args.type, occurred, precision: args.occurred_precision, created: now, links: links(vault, args) };
}

/** Which of these entries are nowhere to be found: not in an open vault, nor (locked) among its private ones. */
export async function goneEntries(vaults: Pick<VaultReader, "getEntry" | "listPrivateStubs">[], ids: string[]): Promise<string[]> {
  let left = ids.filter((id) => !vaults.some((v) => v.getEntry(id)));
  for (const v of vaults) {
    if (!left.length) break;
    const stubs = new Set((await v.listPrivateStubs()).map((x) => x.id));
    left = left.filter((id) => !stubs.has(id));
  }
  return left;
}

/** Adds the cards' facts to what GET /api/refs says about entries. */
export async function withFacts(vault: VaultReader, refs: RefsResponse): Promise<RefsResponse> {
  for (const [id, e] of Object.entries(refs.entries)) {
    const meta = vault.getEntry(id)?.meta;
    if (!meta) continue;
    e.card = entryFacts(vault, meta);
    e.addenda = meta.appended ? await vault.loadEntry(id).then((x) => addenda(x.body).map((a) => a.at), () => undefined) : [];
  }
  return refs;
}
