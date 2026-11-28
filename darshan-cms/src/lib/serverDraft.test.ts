import { expect, test } from "vitest";
import { mergeServerDraft } from "./serverDraft";

test("external server updates adopt clean fields without erasing a dirty nested draft", () => {
  const baseline = { name: "Old", policy: { length: 12, uppercase: true }, url: "old.png" };
  expect(mergeServerDraft({ ...baseline, policy: { ...baseline.policy, length: 20 } }, baseline,
    { name: "Renamed", policy: { length: 14, uppercase: false }, url: null })).toEqual({ name: "Renamed", policy: { length: 20, uppercase: false }, url: null });
});
test("save canonicalization applies only to unchanged submitted fields, preserving post-submit typing", () => {
  const submitted = { name: " acme ", language: "en" };
  expect(mergeServerDraft({ name: "Next draft", language: "en" }, submitted, { name: "ACME", language: "en-IN" })).toEqual({ name: "Next draft", language: "en-IN" });
  expect(mergeServerDraft(submitted, submitted, { name: "ACME", language: "en-IN" })).toEqual({ name: "ACME", language: "en-IN" });
});
