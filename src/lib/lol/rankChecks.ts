/**
 * Decides when a player's rank is worth a Riot call. Rank only moves after a
 * ranked game (or LP decay), and the tracker sees games end through the
 * active-game check it makes every cycle anyway. So the rank is read:
 *
 *   - for a while after a ranked game ended, until the change shows up
 *   - while a found change still waits for its match
 *   - once an hour, for decay and games the tracker did not see
 */
import { QUEUE_FLEX, QUEUE_SOLO } from '../riotTracker.js';
import type { InGameState, TrackedPlayer } from './store.js';

/** league-v4 can show the new LP several minutes after the game ended. */
const AFTER_GAME_MS = 20 * 60 * 1000;
const SAFETY_CHECK_MS = 60 * 60 * 1000;

export function rankedGameEnded(before: InGameState | null, now: InGameState | null): boolean {
	return before !== null && (before.queueId === QUEUE_SOLO || before.queueId === QUEUE_FLEX) && before.gameId !== now?.gameId;
}

export const rankWatchEnd = (now: number) => new Date(now + AFTER_GAME_MS).toISOString();

export function isRankCheckDue(player: TrackedPlayer, now: number): boolean {
	if (!player.entriesLoaded || !player.rankDueAt) return true;
	if (Object.keys(player.pendingAttempts ?? {}).length) return true;
	if (player.rankWatchUntil && now < Date.parse(player.rankWatchUntil)) return true;
	return now >= Date.parse(player.rankDueAt);
}

/** The first check of a player gets a random slot, so the hourly checks don't all land in one cycle. */
export function nextSafetyCheck(player: TrackedPlayer, now: number, random = Math.random()): string {
	return new Date(now + (player.rankDueAt ? SAFETY_CHECK_MS : random * SAFETY_CHECK_MS)).toISOString();
}
