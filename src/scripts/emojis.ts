/**
 * Builds the LauchManager emoji set and uploads it as application emojis.
 *
 *   pnpm emojis:build    download + normalise images into data/emojis/ (128x128 PNG)
 *   pnpm emojis:upload   build, then create every emoji the application does not have yet
 *
 * Sources: Data Dragon (champions, items, summoner spells, runes) and
 * CommunityDragon (stat shards, rank emblems, position icons).
 *
 * Upload is idempotent: emojis are matched by name, existing ones are left
 * alone. Re-run after each patch to add new champions and items.
 * Needs DISCORD_TOKEN and DISCORD_CLIENT_ID in .env.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import dotenv from 'dotenv';
import sharp from 'sharp';
import { REST, Routes } from 'discord.js';
import { cdragonAssetUrl, fetchStaticData, itemIconUrl, runeIconUrl, spellIconUrl, championIconUrl } from '../lib/ddragon.js';
import { POSITIONS, RANK_TIERS, championEmojiName, itemEmojiName, miscEmojiName, positionEmojiName, rankEmojiName, runeEmojiName, spellEmojiName } from '../lib/emojiNames.js';

dotenv.config({ quiet: true });

const OUT_DIR = resolve('data/emojis');
const MAX_BYTES = 256 * 1024;
const SIZE = 128;
const CDRAGON_FE = 'https://raw.communitydragon.org/latest/plugins';

type Source = { name: string; url: string; trim?: boolean; group: string };

/** Map items that only exist as structure/recall buffs, not as something a player holds. */
function isRealItem(id: number): boolean {
	if (id >= 10000) return false; // Arena / mode copies
	if (id >= 1500 && id < 1600) return false; // turret and structure buffs
	return ![2001, 2007, 2403].includes(id);
}

async function collectSources(): Promise<Source[]> {
	const data = await fetchStaticData();
	console.log(`[emojis] Data Dragon ${data.version}`);
	const sources: Source[] = [];

	for (const c of data.champions) sources.push({ group: 'champion', name: championEmojiName(c.id), url: championIconUrl(data.version, c.id) });

	for (const item of data.items.values()) {
		if (!item.summonersRift || !isRealItem(item.id)) continue;
		sources.push({ group: 'item', name: itemEmojiName(item.id), url: itemIconUrl(data.version, item.id) });
	}

	for (const spell of data.spells.values()) {
		if (!spell.modes.includes('CLASSIC') && !spell.modes.includes('ARAM')) continue;
		sources.push({ group: 'spell', name: spellEmojiName(spell.id), url: spellIconUrl(data.version, spell.id) });
	}

	for (const rune of data.runes.values()) sources.push({ group: 'rune', name: runeEmojiName(rune.id), url: runeIconUrl(rune.icon) });
	for (const shard of data.shards) sources.push({ group: 'rune', name: runeEmojiName(shard.id), url: cdragonAssetUrl(shard.iconPath) });

	for (const tier of [...RANK_TIERS, 'UNRANKED']) {
		sources.push({
			group: 'rank',
			name: rankEmojiName(tier),
			url:
				tier === 'UNRANKED'
					? `${CDRAGON_FE}/rcp-fe-lol-static-assets/global/default/images/ranked-mini-crests/unranked.png`
					: `${CDRAGON_FE}/rcp-fe-lol-static-assets/global/default/images/ranked-emblem/emblem-${tier.toLowerCase()}.png`,
			trim: true,
		});
	}

	const positionFile: Record<string, string> = { TOP: 'top', JUNGLE: 'jungle', MIDDLE: 'middle', BOTTOM: 'bottom', UTILITY: 'utility' };
	for (const pos of POSITIONS) {
		sources.push({
			group: 'position',
			name: positionEmojiName(pos),
			url: `${CDRAGON_FE}/rcp-fe-lol-clash/global/default/assets/images/position-selector/positions/icon-position-${positionFile[pos]}.png`,
			trim: true,
		});
	}
	sources.push({
		group: 'misc',
		name: miscEmojiName('fill'),
		url: `${CDRAGON_FE}/rcp-fe-lol-clash/global/default/assets/images/position-selector/positions/icon-position-fill.png`,
		trim: true,
	});

	const seen = new Set<string>();
	return sources.filter((s) => (seen.has(s.name) ? false : (seen.add(s.name), true)));
}

async function normalise(input: Buffer, trim: boolean): Promise<Buffer> {
	let img = sharp(input).ensureAlpha();
	if (trim) img = sharp(await img.trim({ threshold: 1 }).toBuffer());
	const out = await img
		.resize(SIZE, SIZE, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
		.png({ compressionLevel: 9 })
		.toBuffer();
	if (out.length <= MAX_BYTES) return out;
	return sharp(out).png({ palette: true, compressionLevel: 9 }).toBuffer();
}

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
	let next = 0;
	await Promise.all(
		Array.from({ length: size }, async () => {
			while (next < items.length) await fn(items[next++]);
		})
	);
}

async function build(force: boolean): Promise<void> {
	await mkdir(OUT_DIR, { recursive: true });
	const sources = await collectSources();
	const counts: Record<string, number> = {};
	const failed: string[] = [];

	await pool(sources, 8, async (src) => {
		const file = join(OUT_DIR, `${src.name}.png`);
		counts[src.group] = (counts[src.group] ?? 0) + 1;
		if (!force && existsSync(file)) return;
		try {
			const res = await fetch(src.url);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const png = await normalise(Buffer.from(await res.arrayBuffer()), Boolean(src.trim));
			await writeFile(file, png);
		} catch (error) {
			counts[src.group]--;
			failed.push(`${src.name} (${src.url}): ${error instanceof Error ? error.message : error}`);
		}
	});

	console.log(`[emojis] ${Object.values(counts).reduce((a, b) => a + b, 0)} images in ${OUT_DIR}`);
	console.log(
		`[emojis] ${Object.entries(counts)
			.map(([g, n]) => `${g}: ${n}`)
			.join(', ')}`
	);
	if (failed.length) console.warn(`[emojis] ${failed.length} failed:\n  ${failed.join('\n  ')}`);
}

type ApiEmoji = { id: string; name: string };

async function upload(): Promise<void> {
	const token = process.env.DISCORD_TOKEN;
	const appId = process.env.DISCORD_CLIENT_ID;
	if (!token || !appId) throw new Error('DISCORD_TOKEN and DISCORD_CLIENT_ID are required');

	const rest = new REST().setToken(token);
	const existing = (await rest.get(Routes.applicationEmojis(appId))) as { items: ApiEmoji[] };
	const have = new Set(existing.items.map((e) => e.name));
	const files = (await readdir(OUT_DIR)).filter((f) => f.endsWith('.png'));
	const missing = files.filter((f) => !have.has(f.slice(0, -4)));
	console.log(`[emojis] application has ${have.size} emojis, ${missing.length} to upload`);
	if (have.size + missing.length > 2000) throw new Error('Would exceed the 2000 application emoji limit');

	let done = 0;
	for (const file of missing) {
		const name = file.slice(0, -4);
		const image = `data:image/png;base64,${(await readFile(join(OUT_DIR, file))).toString('base64')}`;
		try {
			await rest.post(Routes.applicationEmojis(appId), { body: { name, image } });
			done++;
			if (done % 50 === 0) console.log(`[emojis] uploaded ${done}/${missing.length}`);
		} catch (error) {
			console.warn(`[emojis] ${name} failed: ${error instanceof Error ? error.message : error}`);
		}
	}
	console.log(`[emojis] uploaded ${done}/${missing.length}`);
}

const mode = process.argv[2] ?? 'build';
const force = process.argv.includes('--force');
if (mode === 'build') await build(force);
else if (mode === 'upload') {
	await build(force);
	await upload();
} else {
	console.error('Usage: tsx src/scripts/emojis.ts <build|upload> [--force]');
	process.exit(1);
}
