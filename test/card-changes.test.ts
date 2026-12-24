// A draft card's changes: what Save sends, and what a reply typed instead of Save carries, so
// parts the user made public stay public in the next draft.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardChanges, CARD_CHANGES, saveMessage, withCardChanges } from "../src/shared/card-changes.ts";
import { parseParts } from "../src/shared/private-parts.ts";
import { GUIDES } from "../src/agent/prompts.ts";

const DRAFT = `# Lunch\n\nLunch with Jane. <private suggested="your health">My knee hurt.</private> Then <private suggested="Jane's job">Jane quit.</private>`;
const parts = parseParts(DRAFT);

test("card changes: nothing changed is nothing to send", () => {
  assert.equal(cardChanges(parts, new Set(), []), "");
  assert.equal(saveMessage(parts, new Set(), []), "save");
  assert.equal(withCardChanges("It was Tuesday", ""), "It was Tuesday");
});

test("card changes: save lists parts made public, words kept private and links", () => {
  const marks = [{ kind: "private" as const, text: "Lunch with Jane" }, { kind: "people" as const, text: "Jane" }];
  assert.equal(saveMessage(parts, new Set([1]), marks),
    "save\n\nPrivacy changes:\n- Make part 2 public: “Jane quit.”\n- Keep private: “Lunch with Jane”\n\nLink these:\n- Person: “Jane”");
});

test("card changes: a typed reply carries the card's changes after it", () => {
  const changes = cardChanges(parts, new Set([0]), []);
  assert.equal(withCardChanges("It was Tuesday", changes),
    `It was Tuesday\n\n${CARD_CHANGES}\n\nPrivacy changes:\n- Make part 1 public: “My knee hurt.”`);
});

test("card changes: the drafts guide keeps them in the next draft", () => {
  const p = GUIDES.drafts();
  assert.ok(p.includes(`"${CARD_CHANGES}"`));
  assert.match(p, /never suggest a part the user made public again/);
});
