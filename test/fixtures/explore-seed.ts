// A small invented household for Explore: people, a pet, an org, a place, relations, and
// entries across 2024–2026 (some private, some tagged), a home before the lodge, and the role
// history between them. `extra` adds that many more ordinary
// entries (deterministic), for trying Explore by hand.
import type { LocalVault } from "../../src/core/vault.ts";

/** A word that appears only in private entries, to check nothing private leaks while locked. */
export const SECRET = "Zephyrine";

export async function seedExplore(v: LocalVault, opts: { extra?: number } = {}) {
  const topic = (type: string, slug: string, title: string, summary: string, fields: Record<string, any> = {}) =>
    v.upsertTopic({ type, slug, title, summary, fields });
  await topic("people", "maya-ortiz", "Maya Ortiz", "Lives by Pine Lake. Works at [[northwind-labs]].", {
    relations: [{ kind: "spouse", with: "theo" }, { kind: "works-at", with: "northwind-labs", title: "Designer" }],
  });
  await topic("people", "theo", "Theo", "Maya's husband. Keeps the canoe.");
  await topic("pets", "june", "June", "The dog. Loves the lake.", { relations: [{ kind: "pet-of", with: "maya-ortiz" }] });
  await topic("people", "priya-raman", "Priya Raman", "Engineer at Northwind Labs.", {
    relations: [{ kind: "works-at", with: "northwind-labs" }, { kind: "friend", with: "aldo-ferretti" }],
  });
  await topic("people", "aldo-ferretti", "Aldo Ferretti", "Runs the boat rental at Pine Lake.");
  await topic("orgs", "northwind-labs", "Northwind Labs", "Where Maya and Priya work.");
  await topic("places", "pine-lake-lodge", "Pine Lake lodge", "The lodge on the north shore.", { address: { city: "Pine Lake", country: "US" }, coords: { lat: 46.12, lon: -89.61 } });
  // Home before the lodge: no entries, so it's only on the map and in the role history.
  await topic("places", "cedar-street", "12 Cedar St", "The old apartment.", { address: { city: "Riverton", country: "US" }, coords: { lat: 43.07, lon: -89.4 } });
  await v.setRole("cedar-street", { name: "home", from: "2019", from_precision: "year" });
  await v.setRole("pine-lake-lodge", { name: "home", from: "2024-03", from_precision: "month" });
  await v.upsertTag("family", { kind: "category" });
  await v.upsertTag("lake", { parents: ["family"] });
  await v.upsertTag("work", { kind: "category" });
  await v.upsertTag("offsite-2025", { name: "Offsite 2025", kind: "event", start: "2025-09-18", end: "2025-09-20", parents: ["work"] });
  await topic("projects", "canoe-rebuild", "Canoe rebuild", "Theo's winter project.");

  const entry = (title: string, occurred: string, extra: Record<string, any> = {}, priv = false) =>
    v.createEntry({ title, occurred, body: extra.body ?? `${title}.`, ...extra }, { private: priv });
  await entry("Moved to Pine Lake", "2024-03", { occurred_precision: "month", people: ["maya-ortiz", "theo"], topics: ["pine-lake-lodge"], tags: ["family"] });
  await entry("June comes home", "2024-05-18", { people: ["maya-ortiz", "theo"], topics: ["june"] });
  await entry("Started at Northwind Labs", "2024-09-02", { people: ["maya-ortiz"], topics: ["northwind-labs"] });
  await entry("Team lunch with Priya Raman", "2024-11-14", { people: ["maya-ortiz", "priya-raman"], topics: ["northwind-labs"] });
  await entry("Canoe in the garage", "2025-01-11", { people: ["theo"], topics: ["canoe-rebuild"] });
  await entry("Boat day with Aldo Ferretti", "2025-07-04", { people: ["theo", "aldo-ferretti"], topics: ["pine-lake-lodge"], tags: ["lake"] });
  await entry("Northwind offsite at the lodge", "2025-09-19", { people: ["maya-ortiz", "priya-raman"], topics: ["northwind-labs", "pine-lake-lodge"], tags: ["offsite-2025"] });
  await entry("Quiet year notes", "2025", { occurred_precision: "year" });
  await entry("June's checkup", "2026-02-03", { people: ["maya-ortiz"], topics: ["june"] });
  await entry("Canoe on the water", "2026-06-21", { people: ["theo", "maya-ortiz"], topics: ["canoe-rebuild", "pine-lake-lodge"],
    events: [{ date: "2026-06-20", summary: "Last coat of varnish", kind: "milestone", people: ["theo"] }] });
  // Private: the only entries that put Maya and Aldo together.
  await entry(`${SECRET} surprise for Theo`, "2026-04-12", { people: ["maya-ortiz", "aldo-ferretti"], body: `Planning the ${SECRET} surprise with Aldo.`, tags: [`${SECRET}-plans`] }, true);
  await entry(`${SECRET} follow-up`, "2023-08-30", { people: ["maya-ortiz", "aldo-ferretti"], topics: ["pine-lake-lodge"] }, true);

  const n = opts.extra ?? 0;
  const who = ["maya-ortiz", "theo", "priya-raman", "aldo-ferretti"];
  const what = ["Walk by the lake", "Dinner", "Northwind standup notes", "Lodge weekend", "Canoe work", "Coffee", "Trail run with June"];
  for (let i = 0; i < n; i++) {
    const day = new Date(Date.UTC(2024, 0, 1) + ((i * 37) % 1000) * 86_400_000).toISOString().slice(0, 10);
    const title = what[i % what.length];
    const people = [who[i % who.length], ...(i % 3 === 0 ? [who[(i + 1) % who.length]] : [])];
    const topics = title.includes("Northwind") ? ["northwind-labs"] : title.includes("Lodge") || title.includes("lake") ? ["pine-lake-lodge"]
      : title.includes("Canoe") ? ["canoe-rebuild"] : title.includes("June") ? ["june"] : [];
    await entry(`${title} (${day})`, day, { people, topics }, i % 9 === 4);
  }
}
