import { expect, test } from "vitest";
import { reactionChoices, reactionDisplay, groupChatReactions } from "./chatReactions";

test("legacy reaction aliases have emoji presentation without changing their storage/removal value", () => {
  expect(reactionDisplay(":thumbsup:")).toBe("👍");
  expect(reactionDisplay(":+1:")).toBe("👍");
  expect(reactionDisplay(":heart:")).toBe("❤️");
  expect(reactionDisplay("🫡")).toBe("🫡");
  expect(reactionDisplay(":custom:")).toBe(":custom:");
  for (const key of ["constructor", "toString", "__proto__"]) expect(reactionDisplay(key)).toBe(key);
});
test("all new reaction choices contain Unicode emoji rather than colon aliases", () => {
  expect(reactionChoices).toHaveLength(6);
  expect(new Set(reactionChoices.map(choice => choice.emoji)).size).toBe(6);
  expect(reactionChoices.every(choice => !choice.emoji.includes(":"))).toBe(true);
});

test("legacy and Unicode reactions share one chip and unique-user count while retaining every owned removal key", () => {
  const groups = groupChatReactions([
    { message_id: "m", user_id: "me", emoji: ":thumbsup:" },
    { message_id: "m", user_id: "me", emoji: "👍" },
    { message_id: "m", user_id: "peer", emoji: ":+1:" },
  ], "me");
  expect(groups).toHaveLength(1);
  expect(groups[0].emoji).toBe("👍");
  expect([...groups[0].users]).toEqual(["me", "peer"]);
  expect([...groups[0].ownedRawKeys]).toEqual([":thumbsup:", "👍"]);
});
