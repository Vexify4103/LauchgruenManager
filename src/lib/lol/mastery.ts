/**
 * Champion masteries of all tracked players, for the server ranking in
 * /champion. The tracker refreshes each player once a day (1 Riot call), so
 * the command itself only reads the database.
 *
 *   lol_masteries  { _id: puuid, discordId, updatedAt, champions: [{ id, level, points, lastPlayed }] }
 */
import type { StaticData, Champion } from '../ddragon.js';
import { getDb } from '../mongo.js';
import { getAllMasteries } from '../riotTracker.js';
import { isOptedOut, listOptedOutIds } from './optout.js';
import { getTrackedPlayers } from './store.js';

const REFRESH_MS = 24 * 60 * 60 * 1000;

type ChampionMastery = { id: number; level: number; points: number; lastPlayed: number };
type MasteryDoc = { _id: string; discordId: string; updatedAt: Date; champions: ChampionMastery[] };

export type ChampionRankingEntry = { discordId: string; level: number; points: number; lastPlayed: number };

const col = async () => (await getDb()).collection<MasteryDoc>('lol_masteries');

/** PUUIDs whose masteries were loaded within the last day. */
export async function freshMasteryPuuids(now = Date.now()): Promise<Set<string>> {
	const docs = await (await col()).find({ updatedAt: { $gt: new Date(now - REFRESH_MS) } }, { projection: { _id: 1 } }).toArray();
	return new Set(docs.map((d) => d._id));
}

export async function refreshMasteries(puuid: string, discordId: string): Promise<void> {
	const masteries = await getAllMasteries(puuid);
	if (await isOptedOut(discordId)) return; // opted out while Riot answered
	const champions = masteries.map((m) => ({ id: m.championId, level: m.championLevel, points: m.championPoints, lastPlayed: m.lastPlayTime }));
	await (await col()).replaceOne({ _id: puuid }, { discordId, updatedAt: new Date(), champions }, { upsert: true });
}

/**
 * Everyone who played the champion, most mastery points first. Only accounts
 * the tracker follows right now count: no one who left, unlinked or opted out.
 * `loaded` is how many of the `tracked` accounts have mastery data yet.
 */
export async function championRanking(championKey: number): Promise<{ entries: ChampionRankingEntry[]; loaded: number; tracked: number }> {
	const [players, optedOut, docs] = await Promise.all([
		getTrackedPlayers(),
		listOptedOutIds(),
		(await col()).find({}, { projection: { discordId: 1, champions: { $elemMatch: { id: championKey } } } }).toArray(),
	]);
	const active = new Set(players.filter((p) => !optedOut.has(p.discordId)).map((p) => p._id));
	const loaded = docs.filter((d) => active.has(d._id));
	const entries = loaded
		.flatMap((d) => {
			const m = d.champions?.[0]; // $elemMatch leaves the field out when nothing matches
			return m && m.points > 0 ? [{ discordId: d.discordId, level: m.level, points: m.points, lastPlayed: m.lastPlayed }] : [];
		})
		.sort((a, b) => b.points - a.points);
	return { entries, loaded: loaded.length, tracked: active.size };
}

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Champions matching the input, best first: exact name, then name start, then anywhere in the name. */
export function searchChampions(data: StaticData, input: string): Champion[] {
	const needle = normalize(input);
	const score = (c: Champion) => {
		const names = [normalize(c.name), normalize(c.id)]; // id: "MonkeyKing" for Wukong
		if (names.includes(needle)) return 0;
		if (names[0].startsWith(needle)) return 1;
		return names.some((n) => n.includes(needle)) ? 2 : 3;
	};
	return data.champions
		.map((c) => ({ c, s: score(c) }))
		.filter((x) => x.s < 3)
		.sort((a, b) => a.s - b.s || a.c.name.localeCompare(b.c.name))
		.map((x) => x.c);
}
