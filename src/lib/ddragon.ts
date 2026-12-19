/**
 * Static League data from Data Dragon (champions, items, summoner spells,
 * runes) and CommunityDragon (stat shards, queue names). Loaded once and refreshed every
 * 12 hours so new patches show up without a restart.
 */

const DDRAGON = 'https://ddragon.leagueoflegends.com';
const CDRAGON_GAME_DATA = 'https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default';
const REFRESH_MS = 12 * 60 * 60 * 1000;

export type Champion = { id: string; key: number; name: string };
export type Item = { id: number; name: string; purchasable: boolean; summonersRift: boolean; gold: number; into: number[] };
export type Spell = { id: string; key: number; name: string; modes: string[] };
export type Rune = { id: number; key: string; name: string; icon: string; treeId: number | null };
export type StatShard = { id: number; name: string; iconPath: string };

export type StaticData = {
	version: string;
	champions: Champion[];
	championsByKey: Map<number, Champion>;
	championsById: Map<string, Champion>;
	items: Map<number, Item>;
	spells: Map<number, Spell>;
	runes: Map<number, Rune>;
	shards: StatShard[];
	queueNames: Map<number, string>;
};

async function getJson<T>(url: string): Promise<T> {
	const res = await fetch(url);
	if (!res.ok) throw new Error(`GET ${url} failed: ${res.status}`);
	return (await res.json()) as T;
}

type DdChampionFile = { data: Record<string, { id: string; key: string; name: string }> };
type DdItemFile = {
	data: Record<string, { name: string; maps?: Record<string, boolean>; gold?: { purchasable?: boolean; total?: number }; into?: string[] }>;
};
type DdSpellFile = { data: Record<string, { id: string; key: string; name: string; modes: string[] }> };
type DdRuneTree = { id: number; key: string; name: string; icon: string; slots: { runes: { id: number; key: string; name: string; icon: string }[] }[] };
type CdPerk = { id: number; name: string; iconPath: string };
type CdQueue = { id: number; name: string; shortName: string };

export async function fetchStaticData(version?: string): Promise<StaticData> {
	const v = version ?? (await getJson<string[]>(`${DDRAGON}/api/versions.json`))[0];
	const base = `${DDRAGON}/cdn/${v}/data/en_US`;
	const [champFile, itemFile, spellFile, runeTrees, perks, queues] = await Promise.all([
		getJson<DdChampionFile>(`${base}/champion.json`),
		getJson<DdItemFile>(`${base}/item.json`),
		getJson<DdSpellFile>(`${base}/summoner.json`),
		getJson<DdRuneTree[]>(`${base}/runesReforged.json`),
		getJson<CdPerk[]>(`${CDRAGON_GAME_DATA}/v1/perks.json`).catch(() => [] as CdPerk[]),
		getJson<CdQueue[]>(`${CDRAGON_GAME_DATA}/v1/queues.json`).catch(() => [] as CdQueue[]),
	]);

	const champions = Object.values(champFile.data).map((c) => ({ id: c.id, key: Number(c.key), name: c.name }));
	const items = new Map<number, Item>();
	for (const [id, it] of Object.entries(itemFile.data)) {
		items.set(Number(id), {
			id: Number(id),
			name: it.name,
			purchasable: Boolean(it.gold?.purchasable),
			summonersRift: Boolean(it.maps?.['11']),
			gold: it.gold?.total ?? 0,
			into: (it.into ?? []).map(Number),
		});
	}
	const spells = new Map<number, Spell>();
	for (const s of Object.values(spellFile.data)) spells.set(Number(s.key), { id: s.id, key: Number(s.key), name: s.name, modes: s.modes });

	const runes = new Map<number, Rune>();
	for (const tree of runeTrees) {
		runes.set(tree.id, { id: tree.id, key: tree.key, name: tree.name, icon: tree.icon, treeId: null });
		for (const slot of tree.slots) for (const r of slot.runes) runes.set(r.id, { id: r.id, key: r.key, name: r.name, icon: r.icon, treeId: tree.id });
	}
	const shards = perks.filter((p) => p.id >= 5000 && p.id < 5100);

	const queueNames = new Map<number, string>();
	for (const q of queues) {
		const name = q.shortName || q.name; // "name" can be an internal codename
		if (name) queueNames.set(q.id, name);
	}

	return {
		version: v,
		champions,
		championsByKey: new Map(champions.map((c) => [c.key, c])),
		championsById: new Map(champions.map((c) => [c.id.toLowerCase(), c])),
		items,
		spells,
		runes,
		shards,
		queueNames,
	};
}

let cache: { data: StaticData; loadedAt: number } | null = null;
let loading: Promise<StaticData> | null = null;

/** Cached static data; refreshes in the background when stale. */
export async function getStaticData(): Promise<StaticData> {
	if (cache && Date.now() - cache.loadedAt < REFRESH_MS) return cache.data;
	if (!loading) {
		loading = fetchStaticData()
			.then((data) => {
				cache = { data, loadedAt: Date.now() };
				return data;
			})
			.finally(() => {
				loading = null;
			});
	}
	if (cache) {
		loading.catch((error) => console.warn('[ddragon] refresh failed, serving cached data:', error instanceof Error ? error.message : error));
		return cache.data; // serve stale while refreshing
	}
	return loading;
}

/** Riot's name for a queue, once static data is loaded. */
export function cachedQueueName(queueId: number): string | undefined {
	return cache?.data.queueNames.get(queueId);
}

export function championName(data: StaticData, championIdOrKey: number | string): string {
	const c = typeof championIdOrKey === 'number' ? data.championsByKey.get(championIdOrKey) : data.championsById.get(championIdOrKey.toLowerCase());
	return c?.name ?? String(championIdOrKey);
}

export const championIconUrl = (version: string, ddragonId: string) => `${DDRAGON}/cdn/${version}/img/champion/${ddragonId}.png`;
export const profileIconUrl = (version: string, iconId: number) => `${DDRAGON}/cdn/${version}/img/profileicon/${iconId}.png`;
export const itemIconUrl = (version: string, id: number) => `${DDRAGON}/cdn/${version}/img/item/${id}.png`;
export const spellIconUrl = (version: string, id: string) => `${DDRAGON}/cdn/${version}/img/spell/${id}.png`;
export const runeIconUrl = (icon: string) => `${DDRAGON}/cdn/img/${icon}`;
/** CommunityDragon path from a "/lol-game-data/assets/..." path. */
export const cdragonAssetUrl = (assetPath: string) => `${CDRAGON_GAME_DATA}/${assetPath.replace(/^\/lol-game-data\/assets\//i, '').toLowerCase()}`;
