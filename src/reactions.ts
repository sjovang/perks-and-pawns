export const REACTIONS = {
  '👍': 'Thumbs up',
  '👏': 'Applause',
  '😮': 'Surprise',
  '😄': 'Smile',
  '🤔': 'Thinking',
} as const;

export type ReactionEmoji = keyof typeof REACTIONS;
export type Reaction = { emoji: ReactionEmoji; sentAt: number };

export const REACTION_COOLDOWN_MS = 3000;
export const REACTION_VISIBLE_MS = 6000;

export function isReactionEmoji(value: unknown): value is ReactionEmoji {
  return typeof value === 'string' && Object.hasOwn(REACTIONS, value);
}
