import { test } from "node:test";
import assert from "node:assert/strict";
import { newMention, projectMentions } from "../src/shared/project-mentions.ts";

const projects = [
  { slug: "acme-website", title: "Acme Website" },
  { slug: "northwind", title: "Northwind Labs" },
  { slug: "acme", title: "Acme" },
];
const m = (md: string) => projectMentions(md, projects);

test("project mentions: wikilinks match by slug or title, case-insensitively", () => {
  assert.deepEqual(m("Met about [[Acme Website]] today"), ["acme-website"]);
  assert.deepEqual(m("Met about [[acme-website]] today"), ["acme-website"]);
  assert.deepEqual(m("[[ACME WEBSITE]] and [[Acme-Website]]"), ["acme-website", "acme-website"]);
  assert.deepEqual(m("[[northwind labs]]"), ["northwind"]);
});

test("project mentions: wikilinks with a label or a heading", () => {
  assert.deepEqual(m("see [[acme-website|the site]]"), ["acme-website"]);
  assert.deepEqual(m("see [[acme-website#Goals]]"), ["acme-website"]);
  assert.deepEqual(m("see [[Northwind Labs#Plan|plan]]"), ["northwind"]);
});

test("project mentions: hashtags match slugs, case-insensitively", () => {
  assert.deepEqual(m("#acme-website"), ["acme-website"]);
  assert.deepEqual(m("call about #ACME-website."), ["acme-website"]);
  assert.deepEqual(m("(#acme) done"), ["acme"]);
  assert.deepEqual(m("#Northwind-Labs"), [], "a hashtag matches slugs only, not titles");
});

test("project mentions: headings, anchors and longer tokens aren't hashtags", () => {
  assert.deepEqual(m("# Heading"), []);
  assert.deepEqual(m("## Notes"), []);
  assert.deepEqual(m("##acme"), []);
  assert.deepEqual(m("x#acme"), []);
  assert.deepEqual(m("page#acme"), []);
  assert.deepEqual(m("fill:#acme"), []);
  assert.deepEqual(m("#acme2"), []);
  assert.deepEqual(m("[[Acm"), [], "a wikilink needs its closing brackets");
});

test("project mentions: unknown names are dropped", () => {
  assert.deepEqual(m("[[Someone]] and #nothing"), []);
  assert.deepEqual(projectMentions("[[acme]] #acme", []), []);
});

test("project mentions: private parts and code don't count", () => {
  assert.deepEqual(m("Public. <private>about [[Acme]] and #northwind</private> end"), []);
  assert.deepEqual(m("```\n[[Acme]] #acme\n```\nafter"), []);
  assert.deepEqual(m("~~~md\n#acme\n~~~"), []);
  assert.deepEqual(m("```\nunclosed [[Acme]]"), [], "an open fence runs to the end");
  assert.deepEqual(m("run `#acme` or ``[[Acme]]``"), []);
  assert.deepEqual(m("`code` then #acme"), ["acme"]);
  assert.deepEqual(m("```\nx\n```\n[[Acme]]"), ["acme"]);
});

test("project mentions: text order and repeats, wikilinks and hashtags mixed", () => {
  assert.deepEqual(m("#acme then [[Northwind Labs]], #acme again and [[acme-website]] [[Acme]]"),
    ["acme", "northwind", "acme", "acme-website", "acme"]);
});

test("project mentions: a slug match wins over another project's title", () => {
  const tricky = [{ slug: "beta", title: "Alpha" }, { slug: "alpha", title: "Something" }];
  assert.deepEqual(projectMentions("[[alpha]]", tricky), ["alpha"]);
});

test("newMention: the last slug whose count went up", () => {
  assert.equal(newMention([], ["a"]), "a");
  assert.equal(newMention(["a"], ["a"]), undefined);
  assert.equal(newMention(["a"], ["a", "a"]), "a");
  assert.equal(newMention(["a"], ["b", "a", "c"]), "c");
  assert.equal(newMention(["a", "b"], ["b"]), undefined);
  assert.equal(newMention([], []), undefined);
});
