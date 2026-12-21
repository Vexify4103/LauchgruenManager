/**
 * MongoDB state for LoL tracking.
 *
 *   lol_tracker_settings  one doc (_id "main"): channels, panel message ids, rank roles
 *   lol_tracked_players   one doc per puuid: last league entries, in-game state, last LP change
 *   lol_lp_history        one doc per detected LP change (for recaps later)
 *   lol_masteries         one doc per puuid, see mastery.ts; removed together with the tracked player
 */
import { getDb } from '../mongo.js';
import type { FeedMode } from './highlights.js';
import type { LeagueEntry } from '../riotTracker.js';

export type TrackerSettings = {
	feedChannelId: string | null;
	/** "highlights": only rank changes, streak milestones and standout games. "all": every ranked game. */
	feedMode: FeedMode;
	infoChannelId: string | null;
	infoMessageIds: string[];
	rankRolesEnabled: boolean;
	/** Tier ("GOLD") -> Discord role id. Created by the bot on first enable. */
	rankRoleIds: Record<string, string>;
	leaderboardChannelId: string | null;
	leaderboardMessageIds: string[];
	recapChannelId: string | null;
	/** "This week so far" message in the recap channel, edited every hour. */
	recapPreviewMessageId: string | null;
	/** End (exclusive, ISO) of the last weekly / monthly recap that was posted. */
	lastWeeklyRecapEnd: string | null;
	lastMonthlyRecapEnd: string | null;
};

export type StoredEntry = Pick<LeagueEntry, 'tier' | 'rank' | 'leaguePoints' | 'wins' | 'losses'>;

export type LpChange = {
	queueType: string;
	delta: number | null;
	games: number;
	from: StoredEntry | null;
	to: StoredEntry;
	at: string;
	matchId: string | null;
};

export type InGameState = { gameId: number; queueId: number; championId: number; startedAt: number };

export type TrackedPlayer = {
	_id: string; // puuid
	discordId: string;
	riotId: string;
	/** Server display name at the last check (shown on the infopanel instead of a mention). */
	displayName?: string;
	entries: Record<string, StoredEntry>;
	entriesLoaded: boolean;
	lastChange: LpChange | null;
	inGame: InGameState | null;
	/** Matches already handled (posted or recorded), newest first. */
	postedMatchIds: string[];
	/** Cycles in a row where the LP changed but match-v5 did not list the game yet, per queue type. */
	pendingAttempts?: Record<string, number>;
	/** Current streak per queue type: +n wins or -n losses in a row. */
	streaks?: Record<string, number>;
	/** Last rank check with nothing left pending. A match that ended well before it is not news. */
	rankCheckedAt?: string;
	/** Next hourly rank check, see rankChecks.ts. */
	rankDueAt?: string;
	/** A ranked game just ended: check the rank every cycle until then. */
	rankWatchUntil?: string | null;
	/** Last time anything in this doc changed. */
	updatedAt: string;
};

const DEFAULT_SETTINGS: TrackerSettings = {
	feedChannelId: null,
	feedMode: 'highlights',
	infoChannelId: null,
	infoMessageIds: [],
	rankRolesEnabled: false,
	rankRoleIds: {},
	leaderboardChannelId: null,
	leaderboardMessageIds: [],
	recapChannelId: null,
	recapPreviewMessageId: null,
	lastWeeklyRecapEnd: null,
	lastMonthlyRecapEnd: null,
};

export async function getTrackerSettings(): Promise<TrackerSettings> {
	const db = await getDb();
	const doc = await db.collection<TrackerSettings & { _id: string }>('lol_tracker_settings').findOne({ _id: 'main' });
	if (!doc) return { ...DEFAULT_SETTINGS };
	const { _id, ...rest } = doc;
	void _id;
	return { ...DEFAULT_SETTINGS, ...rest };
}

export async function updateTrackerSettings(patch: Partial<TrackerSettings>): Promise<TrackerSettings> {
	const db = await getDb();
	await db.collection<{ _id: string }>('lol_tracker_settings').updateOne({ _id: 'main' }, { $set: patch }, { upsert: true });
	return getTrackerSettings();
}

const players = async () => (await getDb()).collection<TrackedPlayer>('lol_tracked_players');
const masteries = async () => (await getDb()).collection<{ _id: string; discordId: string }>('lol_masteries');

export async function getTrackedPlayers(): Promise<TrackedPlayer[]> {
	return (await players()).find({}).toArray();
}

export async function getTrackedPlayer(puuid: string): Promise<TrackedPlayer | null> {
	return (await players()).findOne({ _id: puuid });
}

export async function saveTrackedPlayer(player: TrackedPlayer): Promise<void> {
	await (await players()).replaceOne({ _id: player._id }, player, { upsert: true });
}

/** Removes tracked players whose Discord member is no longer linked (or opted out). */
export async function removeTrackedPlayersNotIn(discordIds: string[]): Promise<number> {
	const res = await (await players()).deleteMany({ discordId: { $nin: discordIds } });
	await (await masteries()).deleteMany({ discordId: { $nin: discordIds } });
	return res.deletedCount;
}

/** Removes a member's tracked docs under any other PUUID (tracker key changed or account unresolvable). */
export async function removeTrackedPlayersOfMemberExcept(discordId: string, keepPuuid: string | null): Promise<void> {
	const filter = keepPuuid ? { discordId, _id: { $ne: keepPuuid } } : { discordId };
	// Players last: the tracker only calls this again while an old player doc exists.
	await (await masteries()).deleteMany(filter);
	await (await players()).deleteMany(filter);
}

/** Safe to run on every start; existing indexes are left alone. */
export async function ensureTrackerIndexes(): Promise<void> {
	const history = (await getDb()).collection('lol_lp_history');
	await history.createIndex({ at: 1 });
	await history.createIndex({ discordId: 1 });
}

export async function recordLpChange(puuid: string, discordId: string, change: LpChange): Promise<void> {
	const db = await getDb();
	await db.collection('lol_lp_history').insertOne({ puuid, discordId, ...change });
}
