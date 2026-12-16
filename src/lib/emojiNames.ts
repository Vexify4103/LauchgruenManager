/**
 * Emoji naming scheme shared by the upload script (src/scripts/emojis.ts) and
 * the runtime lookup (src/lib/emojis.ts). Discord emoji names may only contain
 * A-Z, a-z, 0-9 and "_" and must be 2-32 characters long.
 *
 * Changing a name here means the next `pnpm emojis:upload` creates a new emoji
 * and the old one stays behind, so keep these stable.
 */

export const RANK_TIERS = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'] as const;
export type RankTier = (typeof RANK_TIERS)[number];

export const POSITIONS = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'] as const;
export type Position = (typeof POSITIONS)[number];

export function sanitizeEmojiName(raw: string): string {
	const cleaned = raw.replace(/[^A-Za-z0-9_]/g, '').slice(0, 32);
	return cleaned.length >= 2 ? cleaned : `${cleaned}__`.slice(0, 2);
}

/** Champion by Data Dragon id, e.g. "MonkeyKing". */
export const championEmojiName = (ddragonId: string) => sanitizeEmojiName(ddragonId);
export const itemEmojiName = (itemId: number | string) => `item_${itemId}`;
/** Summoner spell by Data Dragon id, e.g. "SummonerFlash". */
export const spellEmojiName = (ddragonId: string) => sanitizeEmojiName(`spell_${ddragonId.replace(/^Summoner/, '')}`);
/** Rune, rune tree or stat shard by numeric perk id. */
export const runeEmojiName = (perkId: number | string) => `rune_${perkId}`;
export const rankEmojiName = (tier: string) => `rank_${tier.toUpperCase()}`;
export const positionEmojiName = (position: string) => `pos_${position.toUpperCase()}`;
export const miscEmojiName = (name: string) => sanitizeEmojiName(`lg_${name}`);
