/**
 * Riot encrypts PUUIDs per registered app: a PUUID the website stored with its
 * key is rejected ("Exception decrypting") by any other key. The tracker key
 * therefore looks every linked account up again by Riot ID once and caches
 * the result per key.
 *
 *   lol_puuid_map  { _id: "<keyFingerprint>:<discordId>", websitePuuid, riotId, puuid | null, resolvedAt }
 *
 * The fingerprint changes when RIOT_API_KEY_TRACKER changes, so a new key
 * resolves everyone again. A Riot ID that no longer exists (renamed account)
 * is retried once a day; the player is skipped meanwhile and is found again
 * after they re-verify on the website.
 */
import { createHash } from 'node:crypto';
import { config } from '../../config.js';
import { getDb } from '../mongo.js';
import { getAccountByRiotId, type Priority } from '../riotTracker.js';

const RETRY_NOT_FOUND_MS = 24 * 60 * 60 * 1000;

type MapDoc = { _id: string; websitePuuid: string; riotId: string; puuid: string | null; resolvedAt: string };

export type LinkedAccount = { discordId: string; puuid: string; riotId: string; gameName?: string; tagLine?: string };

const keyFingerprint = createHash('sha256').update(config.riotTrackerKey).digest('hex').slice(0, 12);

const col = async () => (await getDb()).collection<MapDoc>('lol_puuid_map');

function splitRiotId(account: LinkedAccount): { gameName: string; tagLine: string } | null {
	if (account.gameName && account.tagLine) return { gameName: account.gameName, tagLine: account.tagLine };
	const i = account.riotId.lastIndexOf('#');
	return i > 0 ? { gameName: account.riotId.slice(0, i), tagLine: account.riotId.slice(i + 1) } : null;
}

/** Every cached lookup of the current key by Discord id, so a tracker cycle reads the map once. */
export async function loadPuuidMap(): Promise<Map<string, MapDoc>> {
	const prefix = `${keyFingerprint}:`;
	const docs = await (await col()).find({ _id: { $gte: prefix, $lt: `${keyFingerprint};` } }).toArray(); // ";" follows ":"
	return new Map(docs.map((d) => [d._id.slice(prefix.length), d]));
}

/**
 * PUUID usable with the tracker key, or null when the Riot ID cannot be found.
 * Cached; a cached entry is reused while the website still has the same
 * account linked (same website PUUID and Riot ID). Pass `loaded` from
 * loadPuuidMap to skip the database read.
 */
export async function trackerPuuid(account: LinkedAccount, priority: Priority = 'low', loaded?: Map<string, MapDoc>): Promise<string | null> {
	const id = `${keyFingerprint}:${account.discordId}`;
	const c = await col();
	const cached = loaded ? loaded.get(account.discordId) : await c.findOne({ _id: id });
	if (cached && cached.websitePuuid === account.puuid && cached.riotId === account.riotId) {
		if (cached.puuid) return cached.puuid;
		if (Date.now() - Date.parse(cached.resolvedAt) < RETRY_NOT_FOUND_MS) return null;
	}

	const parts = splitRiotId(account);
	const found = parts ? await getAccountByRiotId(parts.gameName, parts.tagLine, priority) : null;
	const puuid = found?.puuid ?? null;
	await c.replaceOne({ _id: id }, { websitePuuid: account.puuid, riotId: account.riotId, puuid, resolvedAt: new Date().toISOString() }, { upsert: true });
	return puuid;
}
