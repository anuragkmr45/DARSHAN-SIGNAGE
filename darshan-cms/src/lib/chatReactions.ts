import type { ChatReaction } from "@/api/types";

/** Older clients stored colon aliases. Display them without rewriting their removal key. */
const legacyEmoji: Record<string, string> = {
  ":thumbsup:": "👍", ":+1:": "👍", ":thumbsdown:": "👎", ":-1:": "👎",
  ":heart:": "❤️", ":smile:": "😄", ":laughing:": "😆", ":joy:": "😂",
  ":tada:": "🎉", ":fire:": "🔥", ":eyes:": "👀", ":clap:": "👏",
  ":white_check_mark:": "✅", ":100:": "💯", ":thinking:": "🤔",
};
export const reactionDisplay = (value: string): string => Object.prototype.hasOwnProperty.call(legacyEmoji, value) ? legacyEmoji[value] : value;
export const reactionChoices = [
  { emoji: "👍", label: "Thumbs up" }, { emoji: "❤️", label: "Heart" },
  { emoji: "😂", label: "Laugh" }, { emoji: "🎉", label: "Celebrate" },
  { emoji: "👀", label: "Eyes" }, { emoji: "✅", label: "Check" },
];

/** A user counts once even if older and newer clients stored equivalent keys. */
export function groupChatReactions(reactions: ChatReaction[], currentUserId?: string) {
  const groups = new Map<string, { emoji: string; users: Set<string>; ownedRawKeys: Set<string> }>();
  for (const reaction of reactions) {
    const emoji = reactionDisplay(reaction.emoji);
    let group = groups.get(emoji);
    if (!group) { group = { emoji, users: new Set(), ownedRawKeys: new Set() }; groups.set(emoji, group); }
    group.users.add(reaction.user_id);
    if (currentUserId === reaction.user_id) group.ownedRawKeys.add(reaction.emoji);
  }
  return [...groups.values()];
}
