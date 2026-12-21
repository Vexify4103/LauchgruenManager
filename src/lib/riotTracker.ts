/**
 * Riot API calls for player tracking (LP feed, infopanel, profiles).
 *
 * Uses RIOT_API_KEY_TRACKER when set, else RIOT_API_KEY, behind a limiter that
 * stays under personal-key limits (20 calls / 1 s, 100 calls / 120 s). With a
 * separate tracker key, tracking never eats into the tournament scanner's
 * budget. Background work asks with priority "low" so slash commands, which a
 * person waits on, go first.
 */
import { cachedQueueName } from './ddragon.js';
import { config } from '../config.js';
import type { RiotMatch } from '../types.js';
import { RiotApiError } from './riot.js';

const WINDOWS = [
	{ limit: config.riotTrackerRateShort, ms: 1_000 },
	{ limit: config.riotTrackerRateLong, ms: 120_000 },
];

const sent: number[] = [];
const queue: { priority: 'high' | 'low'; resolve: () => void }[] = [];
let pumping = false;

function waitMs(): number {
	const now = Date.now();
	while (sent.length && now - sent[0] > WINDOWS[WINDOWS.length - 1].ms) sent.shift();
	let wait = 0;
	for (const w of WINDOWS) {
		const inWindow = sent.filter((t) => now - t < w.ms);
		if (inWindow.length >= w.limit) wait = Math.max(wait, inWindow[inWindow.length - w.limit] + w.ms - now + 5);
	}
	return wait;
}

async function pump(): Promise<void> {
	if (pumping) return;
	pumping = true;
	try {
		while (queue.length) {
			const delay = waitMs();
			if (delay > 0) {
				await new Promise((r) => setTimeout(r, delay));
				continue;
			}
			const idx = queue.findIndex((q) => q.priority === 'high');
			const [next] = queue.splice(idx === -1 ? 0 : idx, 1);
			sent.push(Date.now());
			next.resolve();
		}
	} finally {
		pumping = false;
	}
}

function slot(priority: 'high' | 'low'): Promise<void> {
	return new Promise((resolve) => {
		queue.push({ priority, resolve });
		void pump();
	});
}

export type Priority = 'high' | 'low';

async function get<T>(url: string, priority: Priority, allow404 = false): Promise<T | null> {
	let networkRetried = false;
	for (let attempt = 0; attempt < 3; attempt++) {
		await slot(priority);
		let res: Response;
		try {
			res = await fetch(url, { headers: { 'X-Riot-Token': config.riotTrackerKey }, signal: AbortSignal.timeout(15_000) });
		} catch (error) {
			// Dropped connection or timeout. One retry only: when Riot is down, a cycle must not hang for an hour.
			if (networkRetried) throw error;
			networkRetried = true;
			await new Promise((r) => setTimeout(r, 1_500));
			continue;
		}
		if (res.status === 404 && allow404) return null;
		if (res.status === 429 || res.status >= 500) {
			const retryAfter = Number(res.headers.get('retry-after'));
			await new Promise((r) => setTimeout(r, Math.min(Math.max(Number.isFinite(retryAfter) ? retryAfter : 2, 1), 30) * 1000));
			continue;
		}
		if (!res.ok) {
			const message =
				res.status === 401 || res.status === 403 ? 'Riot API key is invalid or expired.' : res.status === 404 ? 'Not found at Riot.' : `Riot API error ${res.status}`;
			throw new RiotApiError(res.status, url, message);
		}
		return (await res.json()) as T;
	}
	throw new RiotApiError(429, url, 'Riot API rate limit reached — please try again in a minute.');
}

const platform = () => `https://${config.riotPlatform.toLowerCase()}.api.riotgames.com`;
const region = () => `https://${config.riotRegion}.api.riotgames.com`;

export type LeagueEntry = {
	queueType: 'RANKED_SOLO_5x5' | 'RANKED_FLEX_SR' | string;
	tier: string;
	rank: string;
	leaguePoints: number;
	wins: number;
	losses: number;
	hotStreak?: boolean;
};

export type Summoner = { puuid: string; profileIconId: number; summonerLevel: number };
export type Mastery = { championId: number; championLevel: number; championPoints: number; lastPlayTime: number };
export type RiotAccountInfo = { puuid: string; gameName: string; tagLine: string };

export type ActiveGame = {
	gameId: number;
	gameQueueConfigId: number;
	gameStartTime: number;
	gameLength: number;
	participants: { puuid: string | null; teamId: number; championId: number; spell1Id: number; spell2Id: number; riotId?: string }[];
	bannedChampions: { championId: number; teamId: number }[];
};

export const getLeagueEntries = (puuid: string, p: Priority = 'low') =>
	get<LeagueEntry[]>(`${platform()}/lol/league/v4/entries/by-puuid/${encodeURIComponent(puuid)}`, p).then((r) => r ?? []);

export const getActiveGame = (puuid: string, p: Priority = 'low') =>
	get<ActiveGame>(`${platform()}/lol/spectator/v5/active-games/by-summoner/${encodeURIComponent(puuid)}`, p, true);

export const getSummoner = (puuid: string, p: Priority = 'high') => get<Summoner>(`${platform()}/lol/summoner/v4/summoners/by-puuid/${encodeURIComponent(puuid)}`, p);

export const getTopMasteries = (puuid: string, count: number, p: Priority = 'high') =>
	get<Mastery[]>(`${platform()}/lol/champion-mastery/v4/champion-masteries/by-puuid/${encodeURIComponent(puuid)}/top?count=${count}`, p).then((r) => r ?? []);

export const getAllMasteries = (puuid: string, p: Priority = 'low') =>
	get<Mastery[]>(`${platform()}/lol/champion-mastery/v4/champion-masteries/by-puuid/${encodeURIComponent(puuid)}`, p).then((r) => r ?? []);

export const getAccountByPuuid = (puuid: string, p: Priority = 'high') => get<RiotAccountInfo>(`${region()}/riot/account/v1/accounts/by-puuid/${encodeURIComponent(puuid)}`, p);

export const getAccountByRiotId = (gameName: string, tagLine: string, p: Priority = 'high') =>
	get<RiotAccountInfo>(`${region()}/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`, p, true);

export function getMatchIds(puuid: string, opts: { count?: number; queue?: number; type?: 'ranked'; startTime?: number } = {}, p: Priority = 'low') {
	const params = new URLSearchParams({ count: String(opts.count ?? 5) });
	if (opts.queue !== undefined) params.set('queue', String(opts.queue));
	if (opts.type) params.set('type', opts.type);
	if (opts.startTime !== undefined) params.set('startTime', String(opts.startTime));
	return get<string[]>(`${region()}/lol/match/v5/matches/by-puuid/${encodeURIComponent(puuid)}/ids?${params}`, p).then((r) => r ?? []);
}

export const getMatch = (matchId: string, p: Priority = 'low') => get<RiotMatch>(`${region()}/lol/match/v5/matches/${encodeURIComponent(matchId)}`, p) as Promise<RiotMatch>;

// ─── Queue / rank helpers ──────────────────────────────────────────────────

export const QUEUE_SOLO = 420;
export const QUEUE_FLEX = 440;

export function queueTypeLabel(queueType: string): string {
	if (queueType === 'RANKED_SOLO_5x5') return 'Solo/Duo';
	if (queueType === 'RANKED_FLEX_SR') return 'Flex';
	return queueType;
}

/** Preferred labels; every other queue uses Riot's own name from the static data. */
const QUEUE_NAMES: Record<number, string> = {
	0: 'Custom',
	400: 'Normal Draft',
	420: 'Ranked Solo/Duo',
	430: 'Normal Blind',
	440: 'Ranked Flex',
	450: 'ARAM',
	480: 'Swiftplay',
	490: 'Quickplay',
	700: 'Clash',
	720: 'ARAM Clash',
	900: 'ARURF',
	1700: 'Arena',
	1710: 'Arena',
	1750: 'Arena', // 3x6
	1900: 'URF',
	2300: 'Brawl',
	2400: 'ARAM Mayhem',
	2401: 'ARAM Mayhem',
	2403: 'ARAM Mayhem',
	2405: 'ARAM Mayhem',
};

export function queueName(queueId: number): string {
	return QUEUE_NAMES[queueId] ?? cachedQueueName(queueId) ?? `Queue ${queueId}`;
}

const TIER_ORDER = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const DIVISION_ORDER = ['IV', 'III', 'II', 'I'];
const APEX = new Set(['MASTER', 'GRANDMASTER', 'CHALLENGER']);

/** One number per rank so LP changes across divisions and tiers can be compared. */
export function rankScore(e: Pick<LeagueEntry, 'tier' | 'rank' | 'leaguePoints'>): number {
	const t = TIER_ORDER.indexOf(e.tier);
	if (t < 0) return -1;
	if (APEX.has(e.tier)) return 2800 + e.leaguePoints; // Master+ share one LP ladder
	return t * 400 + DIVISION_ORDER.indexOf(e.rank) * 100 + e.leaguePoints;
}

export function tierLabel(tier: string): string {
	return tier.charAt(0) + tier.slice(1).toLowerCase();
}

export function divisionNumber(rank: string): number {
	return 4 - DIVISION_ORDER.indexOf(rank);
}

/** "Emerald 4 40 LP" / "Grandmaster 612 LP" / "Unranked". */
export function formatRank(e: Pick<LeagueEntry, 'tier' | 'rank' | 'leaguePoints'> | null | undefined): string {
	if (!e || !e.tier) return 'Unranked';
	if (APEX.has(e.tier)) return `${tierLabel(e.tier)} ${e.leaguePoints} LP`;
	return `${tierLabel(e.tier)} ${divisionNumber(e.rank)} ${e.leaguePoints} LP`;
}

export function isApex(tier: string): boolean {
	return APEX.has(tier);
}

export { TIER_ORDER };
