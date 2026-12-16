/**
 * Which ranked games are worth an LP feed post in "highlights" mode:
 * rank changes, streak milestones and standout games. In "all" mode every
 * game is posted and these reasons are only shown as a headline.
 */
import type { RiotMatch, RiotMatchParticipant } from '../../types.js';
import { divisionNumber, isApex, tierLabel } from '../riotTracker.js';
import { isRemake } from './matches.js';
import type { LpChange } from './store.js';

export type FeedMode = 'highlights' | 'all';

/** Win streaks (+) and loss streaks (-) that get a post. */
const STREAK_MILESTONES = [3, 5, 7, 10];

/** A 0-death game only counts as a highlight with at least this many kills + assists. */
const PERFECT_GAME_MIN_TAKEDOWNS = 20;

function isMilestone(n: number): boolean {
	return STREAK_MILESTONES.includes(n) || (n > 10 && n % 5 === 0);
}

/** True when the streak reached or passed a milestone with this change (several games can land at once). */
function crossedStreakMilestone(previous: number, streak: number): boolean {
	if (streak === 0) return false;
	const sameDirection = Math.sign(previous) === Math.sign(streak);
	const start = sameDirection ? Math.abs(previous) + 1 : 1;
	for (let n = start; n <= Math.abs(streak); n++) if (isMilestone(n)) return true;
	return false;
}

/**
 * Streak after this change. With several games between two checks only the
 * W/L totals are known: all wins extend a win streak, all losses a loss
 * streak, a mix restarts from the newest game.
 */
export function nextStreak(previous: number, change: LpChange, newestWon: boolean | null): number {
	if (!change.from) return newestWon === null ? 0 : newestWon ? 1 : -1;
	const wins = change.to.wins - change.from.wins;
	const losses = change.to.losses - change.from.losses;
	if (wins > 0 && losses === 0) return Math.max(previous, 0) + wins;
	if (losses > 0 && wins === 0) return Math.min(previous, 0) - losses;
	if (newestWon === null) return previous;
	return newestWon ? 1 : -1;
}

function rankName(e: { tier: string; rank: string }): string {
	return isApex(e.tier) ? tierLabel(e.tier) : `${tierLabel(e.tier)} ${divisionNumber(e.rank)}`;
}

/** Headline reasons for this game, most important first. Empty = nothing special. */
export function feedHighlights(change: LpChange, match: RiotMatch, me: RiotMatchParticipant, streak: number, previousStreak: number): string[] {
	const reasons: string[] = [];
	const from = change.from;
	const to = change.to;

	if (!from?.tier) reasons.push(`🎯 **Placed in ${rankName(to)}**`);
	else if (from.tier !== to.tier || (!isApex(to.tier) && from.rank !== to.rank)) {
		const up = (change.delta ?? 0) > 0;
		reasons.push(up ? `🎉 **Promoted to ${rankName(to)}!**` : `📉 **Demoted to ${rankName(to)}**`);
	}

	if (crossedStreakMilestone(previousStreak, streak) && !isRemake(match)) {
		reasons.push(streak > 0 ? `🔥 **${streak} wins in a row**` : `🧊 **${-streak} losses in a row**`);
	}

	if (!isRemake(match)) {
		if (me.pentaKills > 0) reasons.push('⚔️ **PENTAKILL**');
		else if (me.quadraKills > 0) reasons.push('⚔️ **Quadrakill**');
		if (me.kills >= 15) reasons.push(`💥 **${me.kills} kills**`);
		if (me.deaths === 0 && me.kills + me.assists >= PERFECT_GAME_MIN_TAKEDOWNS) reasons.push(`🛡️ **Perfect game** (0 deaths, ${me.kills + me.assists} kills + assists)`);
	}
	return reasons;
}
