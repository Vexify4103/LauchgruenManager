/**
 * Runtime lookup for the application emojis uploaded by `pnpm emojis:upload`.
 * Every helper falls back to plain text when an emoji is missing, so embeds
 * still read fine before the upload ran or right after a new patch.
 */
import type { Client } from 'discord.js';
import type { StaticData } from './ddragon.js';
import { championEmojiName, itemEmojiName, miscEmojiName, positionEmojiName, rankEmojiName, runeEmojiName, spellEmojiName } from './emojiNames.js';

const emojiByName = new Map<string, string>();

export async function loadApplicationEmojis(client: Client): Promise<number> {
	if (!client.application) return 0;
	const emojis = await client.application.emojis.fetch();
	emojiByName.clear();
	for (const emoji of emojis.values()) {
		if (emoji.name) emojiByName.set(emoji.name, emoji.animated ? `<a:${emoji.name}:${emoji.id}>` : `<:${emoji.name}:${emoji.id}>`);
	}
	return emojiByName.size;
}

export function emoji(name: string, fallback = ''): string {
	return emojiByName.get(name) ?? fallback;
}

export function championEmoji(data: StaticData, championIdOrKey: number | string): string {
	const champ = typeof championIdOrKey === 'number' ? data.championsByKey.get(championIdOrKey) : data.championsById.get(championIdOrKey.toLowerCase());
	if (!champ) return String(championIdOrKey);
	return emoji(championEmojiName(champ.id), champ.name);
}

export function itemEmoji(data: StaticData, itemId: number): string {
	if (!itemId) return '';
	return emoji(itemEmojiName(itemId), data.items.get(itemId)?.name ?? `#${itemId}`);
}

export function spellEmoji(data: StaticData, spellKey: number): string {
	const spell = data.spells.get(spellKey);
	if (!spell) return '';
	return emoji(spellEmojiName(spell.id), spell.name);
}

export function runeEmoji(data: StaticData, perkId: number): string {
	const name = data.runes.get(perkId)?.name ?? data.shards.find((s) => s.id === perkId)?.name ?? '';
	return emoji(runeEmojiName(perkId), name);
}

export function rankEmoji(tier: string | null | undefined): string {
	return emoji(rankEmojiName(tier || 'UNRANKED'));
}

export function positionEmoji(position: string | null | undefined): string {
	if (!position) return emoji(miscEmojiName('fill'));
	return emoji(positionEmojiName(position), '');
}
