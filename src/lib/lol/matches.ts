/** Match fetches with a small in-memory cache (matches never change once finished). */
import type { RiotMatch, RiotMatchParticipant } from '../../types.js';
import { getMatch, type Priority } from '../riotTracker.js';

const CACHE_SIZE = 100; // about 90 KB of memory per match
const cache = new Map<string, RiotMatch>();

export async function getMatchCached(matchId: string, priority: Priority = 'high'): Promise<RiotMatch> {
	const hit = cache.get(matchId);
	if (hit) {
		cache.delete(matchId);
		cache.set(matchId, hit);
		return hit;
	}
	const match = await getMatch(matchId, priority);
	cache.set(matchId, match);
	if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string);
	return match;
}

export function participantOf(match: RiotMatch, puuid: string): RiotMatchParticipant | undefined {
	return match.info.participants.find((p) => p.puuid === puuid);
}

export function playerName(p: RiotMatchParticipant): string {
	if (p.riotIdGameName) return p.riotIdTagline ? `${p.riotIdGameName}#${p.riotIdTagline}` : p.riotIdGameName;
	return p.summonerName || 'Unknown';
}

export function cs(p: RiotMatchParticipant): number {
	return p.totalMinionsKilled + p.neutralMinionsKilled;
}

export function killParticipation(match: RiotMatch, p: RiotMatchParticipant): number {
	if (p.challenges?.killParticipation !== undefined) return p.challenges.killParticipation;
	const teamKills = match.info.participants.filter((x) => x.teamId === p.teamId).reduce((s, x) => s + x.kills, 0);
	return teamKills ? (p.kills + p.assists) / teamKills : 0;
}

export function isRemake(match: RiotMatch): boolean {
	return match.info.participants.some((p) => p.gameEndedInEarlySurrender) || match.info.gameDuration < 300;
}

export function formatDuration(seconds: number): string {
	const m = Math.floor(seconds / 60);
	const s = Math.floor(seconds % 60);
	return `${m}:${String(s).padStart(2, '0')}`;
}

export function itemsOf(p: RiotMatchParticipant): number[] {
	return [p.item0, p.item1, p.item2, p.item3, p.item4, p.item5, p.item6].map((i) => i ?? 0);
}

export function keystoneOf(p: RiotMatchParticipant): number | null {
	return p.perks?.styles?.[0]?.selections?.[0]?.perk ?? null;
}

export function secondaryTreeOf(p: RiotMatchParticipant): number | null {
	return p.perks?.styles?.[1]?.style ?? null;
}

const POSITION_ORDER = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];

/** Team participants ordered top -> support when positions are known. */
export function teamPlayers(match: RiotMatch, teamId: number): RiotMatchParticipant[] {
	const list = match.info.participants.filter((p) => p.teamId === teamId);
	return [...list].sort((a, b) => {
		const ia = POSITION_ORDER.indexOf(a.teamPosition ?? '');
		const ib = POSITION_ORDER.indexOf(b.teamPosition ?? '');
		return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib);
	});
}

export function formatNumber(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
	if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}K`;
	return String(n);
}
