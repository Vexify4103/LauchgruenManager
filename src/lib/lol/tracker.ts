/**
 * Background LoL tracker. Every cycle it checks each Riot account linked on
 * the website (verified_riot_accounts) once:
 *
 *   - active game (1 call, only while the infopanel is set up)
 *   - league entries (1 call, only after a ranked game and once an hour, see
 *     rankChecks.ts; every cycle while the infopanel is off): more ranked games
 *     than last time -> post an LP feed embed for the newest match of that
 *     queue (2 more calls)
 *   - champion masteries (1 call, once a day) for /champion
 *
 * Then it syncs the rank roles. The infopanel has its own clock: it is redrawn
 * from the stored data every 10 minutes (:00, :10, :20 ...). A cycle takes
 * about as long as the Riot limiter allows; the next one starts
 * TRACKER_INTERVAL_SEC after the previous one started, or right after it ends
 * if it ran longer.
 */
import { isDeepStrictEqual } from 'node:util';
import { type Client, type Guild, type GuildTextBasedChannel, type Message } from 'discord.js';
import cron from 'node-cron';
import { config } from '../../config.js';
import { getStaticData, type StaticData } from '../ddragon.js';
import { logInfo } from '../logger.js';
import { RiotApiError } from '../riot.js';
import { QUEUE_FLEX, QUEUE_SOLO, TIER_ORDER, getActiveGame, getLeagueEntries, getMatchIds, rankScore, tierLabel, type LeagueEntry } from '../riotTracker.js';
import { loadStorageFresh } from '../storage.js';
import { getLiveChannels } from '../twitch.js';
import { listVerifiedAccounts, type VerifiedRiotAccount } from '../verifiedAccounts.js';
import { isOptedOut, listOptedOutIds, purgeTrackingData } from './optout.js';
import { loadPuuidMap, trackerPuuid } from './puuidMap.js';
import { isRankCheckDue, nextSafetyCheck, rankWatchEnd, rankedGameEnded } from './rankChecks.js';
import { freshMasteryPuuids, refreshMasteries } from './mastery.js';
import { cleanupInactive } from './retention.js';
import { feedHighlights, nextStreak } from './highlights.js';
import { buildInfoPanelEmbeds, buildLpFeedEmbed, feedButtons, packEmbedsIntoMessages, type PanelGroup, type PanelMember } from './embeds.js';
import { getMatchCached, isRemake, participantOf } from './matches.js';
import {
	ensureTrackerIndexes,
	getTrackedPlayers,
	getTrackerSettings,
	recordLpChange,
	removeTrackedPlayersNotIn,
	removeTrackedPlayersOfMemberExcept,
	saveTrackedPlayer,
	updateTrackerSettings,
	type LpChange,
	type StoredEntry,
	type TrackedPlayer,
	type TrackerSettings,
} from './store.js';

const INFO_PANEL_EVERY_MIN = 10;
const CLEANUP_EVERY_MS = 60 * 60 * 1000;

const QUEUES: { queueType: string; queueId: number }[] = [
	{ queueType: 'RANKED_SOLO_5x5', queueId: QUEUE_SOLO },
	{ queueType: 'RANKED_FLEX_SR', queueId: QUEUE_FLEX },
];

const TIER_COLORS: Record<string, number> = {
	IRON: 0x5e5250,
	BRONZE: 0x8c513a,
	SILVER: 0x80989d,
	GOLD: 0xcd8837,
	PLATINUM: 0x4e9996,
	EMERALD: 0x2a9d5c,
	DIAMOND: 0x576bce,
	MASTER: 0x9d48e0,
	GRANDMASTER: 0xcd4545,
	CHALLENGER: 0xf4c874,
};

/** A match may end up to this long before the previous check and still count (league-v4 lags too). */
const MATCH_END_SLACK_MS = 10 * 60 * 1000;
/** Cycles to wait for match-v5 to list a game before recording the LP change without it. */
const MAX_MATCH_WAIT_CYCLES = 5;

let timer: NodeJS.Timeout | null = null;
let running = false;
let lastCleanupAt = 0;
let lastCycle: { startedAt: number; durationMs: number; checked: number; posted: number; errors: number; unresolved: number; rankChecks: number } | null = null;
let authErrorLogged = false;

export function isTrackerRunning(): boolean {
	return running;
}

export function getTrackerStatus() {
	return { running, scheduled: Boolean(timer), lastCycle };
}

function toStored(e: LeagueEntry): StoredEntry {
	return { tier: e.tier, rank: e.rank, leaguePoints: e.leaguePoints, wins: e.wins, losses: e.losses };
}

async function textChannel(client: Client, id: string | null): Promise<GuildTextBasedChannel | null> {
	if (!id) return null;
	const ch = await client.channels.fetch(id).catch(() => null);
	return ch && ch.isTextBased() && !ch.isDMBased() ? (ch as GuildTextBasedChannel) : null;
}

// ─── Per-account check ──────────────────────────────────────────────────────

async function checkAccount(
	client: Client,
	data: StaticData,
	settings: TrackerSettings,
	account: VerifiedRiotAccount,
	previous: TrackedPlayer | undefined
): Promise<{ player: TrackedPlayer; posted: number; rankChecked: boolean }> {
	const player: TrackedPlayer = previous
		? { ...previous, discordId: account.discordId }
		: {
				_id: account.puuid,
				discordId: account.discordId,
				riotId: account.riotId,
				entries: {},
				entriesLoaded: false,
				lastChange: null,
				inGame: null,
				postedMatchIds: [],
				updatedAt: new Date().toISOString(),
			};

	player.riotId = account.riotId;

	if (settings.infoChannelId) {
		const game = await getActiveGame(account.puuid);
		const me = game?.participants.find((p) => p.puuid === account.puuid);
		player.inGame = game && me ? { gameId: game.gameId, queueId: game.gameQueueConfigId, championId: me.championId, startedAt: game.gameStartTime || Date.now() } : null;
		if (rankedGameEnded(previous?.inGame ?? null, player.inGame)) player.rankWatchUntil = rankWatchEnd(Date.now());
		if (!isRankCheckDue(player, Date.now())) return { player, posted: 0, rankChecked: false };
	} else {
		player.inGame = null; // only checked while the infopanel is on
	}

	const entries = await getLeagueEntries(account.puuid);
	const checkedAt = Date.now();
	const changes: LpChange[] = [];
	const nextEntries: Record<string, StoredEntry> = { ...player.entries };

	for (const { queueType } of QUEUES) {
		const now = entries.find((e) => e.queueType === queueType);
		if (!now) continue; // unranked or decayed out: keep the old entry
		const before = player.entries[queueType] ?? null;
		nextEntries[queueType] = toStored(now);
		if (!player.entriesLoaded) continue; // first sight: remember, don't post

		const gamesBefore = before ? before.wins + before.losses : 0;
		const gamesNow = now.wins + now.losses;
		if (gamesNow <= gamesBefore) continue; // season reset or nothing new

		changes.push({
			queueType,
			delta: before?.tier ? rankScore(now) - rankScore(before) : null,
			games: gamesNow - gamesBefore,
			from: before,
			to: toStored(now),
			at: new Date().toISOString(),
			matchId: null,
		});
	}
	player.entriesLoaded = true;

	// Opted out while this cycle runs: post and record nothing (the caller drops the player).
	if (changes.length && (await isOptedOut(account.discordId))) return { player, posted: 0, rankChecked: true };

	// League-v4 often shows the new LP a few minutes before match-v5 lists the
	// game. Only accept a match that ended after the last settled rank check (rankCheckedAt) and was not
	// handled yet; otherwise keep the old entry so the next cycle retries.
	const previousCheck = previous ? Date.parse(previous.rankCheckedAt ?? previous.updatedAt) : Date.now();
	// Only what is still open: a leftover entry would force a rank check every cycle.
	const pending = Object.fromEntries(Object.entries(player.pendingAttempts ?? {}).filter(([queueType]) => changes.some((c) => c.queueType === queueType)));
	let posted = 0;
	for (const change of changes) {
		const queueId = QUEUES.find((q) => q.queueType === change.queueType)!.queueId;
		const [matchId] = await getMatchIds(account.puuid, { queue: queueId, count: 1 });
		let match = matchId && !player.postedMatchIds.includes(matchId) ? await getMatchCached(matchId, 'low') : null;
		const ended = match ? (match.info.gameEndTimestamp ?? match.info.gameCreation + match.info.gameDuration * 1000) : 0;
		if (match && ended < previousCheck - MATCH_END_SLACK_MS) match = null;
		const me = match ? participantOf(match, account.puuid) : undefined;

		if (!match || !me) {
			const attempts = (pending[change.queueType] ?? 0) + 1;
			if (attempts < MAX_MATCH_WAIT_CYCLES) {
				pending[change.queueType] = attempts;
				if (change.from) nextEntries[change.queueType] = change.from;
				else delete nextEntries[change.queueType];
				continue;
			}
			// Gave up waiting: keep the new rank, record the change without a match.
			delete pending[change.queueType];
			player.streaks = { ...(player.streaks ?? {}), [change.queueType]: nextStreak(player.streaks?.[change.queueType] ?? 0, change, null) };
			player.lastChange = change;
			await recordLpChange(account.puuid, account.discordId, change);
			continue;
		}

		delete pending[change.queueType];
		change.matchId = match.metadata.matchId;
		player.lastChange = change;
		player.postedMatchIds = [change.matchId, ...player.postedMatchIds].slice(0, 20);

		const streaks = { ...(player.streaks ?? {}) };
		const previousStreak = streaks[change.queueType] ?? 0;
		streaks[change.queueType] = nextStreak(previousStreak, change, isRemake(match) ? null : me.win);
		player.streaks = streaks;
		const highlights = feedHighlights(change, match, me, streaks[change.queueType], previousStreak);
		const worthPosting = settings.feedMode === 'all' || highlights.length > 0;

		const channel = worthPosting ? await textChannel(client, settings.feedChannelId) : null;
		if (channel) {
			try {
				const member = await channel.guild.members.fetch(account.discordId).catch(() => null);
				const embed = buildLpFeedEmbed({
					data,
					match,
					player: me,
					change,
					displayName: member?.displayName ?? account.gameName,
					avatarUrl: member?.displayAvatarURL(),
					highlights,
				});
				const liveUrl = (await getLiveChannels([account.discordId])).get(account.discordId);
				await channel.send({ embeds: [embed], components: [feedButtons(change.matchId, match.info.participants.indexOf(me), liveUrl)] });
				posted++;
			} catch (error) {
				console.warn(`[tracker] LP feed post for ${account.riotId} failed:`, error instanceof Error ? error.message : error);
			}
		}
		await recordLpChange(account.puuid, account.discordId, change);
	}
	player.entries = nextEntries;
	player.pendingAttempts = pending;
	player.rankDueAt = nextSafetyCheck(player, checkedAt);
	if (!Object.keys(pending).length) {
		if (changes.length) player.rankWatchUntil = null; // the change is in, stop watching
		// Keep the old time while a finished game's LP is still missing, or its match would look too old later.
		const watching = player.rankWatchUntil && checkedAt < Date.parse(player.rankWatchUntil);
		if (!watching) player.rankCheckedAt = new Date(checkedAt).toISOString();
	}
	return { player, posted, rankChecked: true };
}

// ─── Infopanel ──────────────────────────────────────────────────────────────

let infoPanelQueue: Promise<void> = Promise.resolve();

/** Serialized: the 10-minute refresh and a command must not both post a fresh panel. */
export function refreshInfoPanel(client: Client): Promise<void> {
	const run = infoPanelQueue.then(() => doRefreshInfoPanel(client));
	infoPanelQueue = run.catch(() => undefined);
	return run;
}

async function doRefreshInfoPanel(client: Client): Promise<void> {
	const settings = await getTrackerSettings();
	const channel = await textChannel(client, settings.infoChannelId);
	if (!channel) return;
	const data = await getStaticData();
	const [allTracked, storage, optedOut] = await Promise.all([getTrackedPlayers(), loadStorageFresh(), listOptedOutIds()]);
	const tracked = allTracked.filter((p) => !optedOut.has(p.discordId));
	const live = await getLiveChannels(tracked.filter((p) => p.inGame).map((p) => p.discordId));

	const toMember = (p: TrackedPlayer): PanelMember => ({
		discordId: p.discordId,
		displayName: p.displayName ?? null,
		riotId: p.riotId,
		solo: p.entries['RANKED_SOLO_5x5'] ?? null,
		flex: p.entries['RANKED_FLEX_SR'] ?? null,
		lastChange: p.lastChange,
		inGame: p.inGame,
		liveUrl: live.get(p.discordId),
	});
	const score = (m: PanelMember) => {
		const e = m.solo ?? m.flex;
		return e ? rankScore(e) : -1;
	};
	const byScore = (a: PanelMember, b: PanelMember) => Number(Boolean(b.inGame)) - Number(Boolean(a.inGame)) || score(b) - score(a);

	const groups: PanelGroup[] = [];
	const placed = new Set<string>();
	for (const team of Object.values(storage.teams).sort((a, b) => a.name.localeCompare(b.name))) {
		const ids = new Set(team.players.map((pl) => pl.discordId).filter(Boolean));
		const members = tracked.filter((p) => ids.has(p.discordId) && !placed.has(p._id)).map(toMember);
		members.forEach((m) => placed.add(tracked.find((p) => p.discordId === m.discordId)!._id));
		if (members.length) groups.push({ name: team.name, members: members.sort(byScore) });
	}
	const rest = tracked.filter((p) => !placed.has(p._id)).map(toMember);
	if (rest.length) groups.push({ name: groups.length ? 'No Team' : 'Members', members: rest.sort(byScore) });

	const embeds = buildInfoPanelEmbeds(data, groups, {
		refreshedEveryMin: INFO_PANEL_EVERY_MIN,
		inGameCount: tracked.filter((p) => p.inGame).length,
	});

	const messages = packEmbedsIntoMessages(embeds);
	const ids = [...settings.infoMessageIds];
	const keep: string[] = [];
	for (let i = 0; i < messages.length; i++) {
		let msg: Message | null = ids[i] ? await channel.messages.fetch(ids[i]).catch(() => null) : null;
		if (msg) await msg.edit({ embeds: messages[i] });
		else msg = await channel.send({ embeds: messages[i], allowedMentions: { parse: [] } });
		keep.push(msg.id);
	}
	for (const extra of ids.slice(messages.length)) {
		await channel.messages.delete(extra).catch(() => null);
	}
	if (keep.join() !== ids.join()) await updateTrackerSettings({ infoMessageIds: keep });
}

// ─── Rank roles ─────────────────────────────────────────────────────────────

export async function ensureRankRoles(guild: Guild): Promise<Record<string, string>> {
	const settings = await getTrackerSettings();
	const ids = { ...settings.rankRoleIds };
	await guild.roles.fetch();
	for (const tier of TIER_ORDER) {
		if (ids[tier] && guild.roles.cache.has(ids[tier])) continue;
		// Always create our own role: adopting an existing "Gold" role by name would let the
		// sync below strip it from members who got it some other way.
		const role = await guild.roles.create({ name: tierLabel(tier), color: TIER_COLORS[tier], hoist: false, mentionable: false, reason: 'LauchManager rank roles' });
		ids[tier] = role.id;
	}
	await updateTrackerSettings({ rankRoleIds: ids });
	return ids;
}

export async function syncRankRoles(client: Client): Promise<{ added: number; removed: number }> {
	const settings = await getTrackerSettings();
	const guild = await client.guilds.fetch(config.guildId).catch(() => null);
	if (!guild || !settings.rankRolesEnabled) return { added: 0, removed: 0 };
	const roleIds = await ensureRankRoles(guild);
	const allRoleIds = new Set(Object.values(roleIds));
	const [tracked, optedOut] = await Promise.all([getTrackedPlayers(), listOptedOutIds()]);
	// Fetch only linked members, opted-out members and current holders of our roles, not the whole guild.
	const memberIds = new Set([...tracked.map((p) => p.discordId), ...optedOut]);
	for (const roleId of allRoleIds) for (const id of guild.roles.cache.get(roleId)?.members.keys() ?? []) memberIds.add(id);
	const ids = [...memberIds];
	for (let i = 0; i < ids.length; i += 100) await guild.members.fetch({ user: ids.slice(i, i + 100) }).catch(() => null);

	const desired = new Map<string, string | null>();
	const bestByMember = new Map<string, StoredEntry | null>();
	for (const p of tracked.filter((t) => !optedOut.has(t.discordId))) {
		const best = [p.entries['RANKED_SOLO_5x5'], p.entries['RANKED_FLEX_SR']].filter((e): e is StoredEntry => Boolean(e?.tier)).sort((a, b) => rankScore(b) - rankScore(a))[0];
		const current = bestByMember.get(p.discordId);
		// One member normally has one linked account; if not, the higher rank wins.
		if (current === undefined || (best && (!current || rankScore(best) > rankScore(current)))) bestByMember.set(p.discordId, best ?? null);
	}
	for (const [discordId, best] of bestByMember) desired.set(discordId, best ? roleIds[best.tier] : null);

	let added = 0;
	let removed = 0;
	for (const id of ids) {
		const member = guild.members.cache.get(id);
		if (!member) continue;
		const want = desired.get(member.id) ?? null;
		const have = member.roles.cache.filter((r) => allRoleIds.has(r.id));
		const toRemove = have.filter((r) => r.id !== want).map((r) => r.id);
		const toAdd = want && !member.roles.cache.has(want) ? [want] : [];
		if (!toRemove.length && !toAdd.length) continue;
		try {
			if (toRemove.length) await member.roles.remove(toRemove, 'LauchManager rank roles');
			if (toAdd.length) await member.roles.add(toAdd, 'LauchManager rank roles');
			added += toAdd.length;
			removed += toRemove.length;
		} catch (error) {
			console.warn(`[tracker] rank role update for ${member.user.tag} failed:`, error instanceof Error ? error.message : error);
		}
	}
	return { added, removed };
}

/**
 * Display names of the given users that are still on the server, or null when
 * the server can't be read (then nobody is dropped).
 */
async function serverMembers(client: Client, ids: string[]): Promise<Map<string, string> | null> {
	const guild = await client.guilds.fetch(config.guildId).catch(() => null);
	if (!guild) return null;
	const names = new Map<string, string>();
	try {
		for (let i = 0; i < ids.length; i += 100) {
			const found = await guild.members.fetch({ user: ids.slice(i, i + 100) });
			for (const m of found.values()) names.set(m.id, m.displayName);
		}
	} catch (error) {
		console.warn('[tracker] could not read server members:', error instanceof Error ? error.message : error);
		return null;
	}
	return names;
}

// ─── Cycle + scheduling ─────────────────────────────────────────────────────

export async function runTrackerCycle(client: Client): Promise<void> {
	if (running) return;
	running = true;
	const startedAt = Date.now();
	let checked = 0;
	let posted = 0;
	let errors = 0;
	let unresolved = 0;
	let rankChecks = 0;
	try {
		const settings = await getTrackerSettings();
		if (!settings.feedChannelId && !settings.infoChannelId && !settings.rankRolesEnabled) return;

		const data = await getStaticData();
		const linked = (await listVerifiedAccounts()).filter((a) => a.puuid);
		if (!linked.length) return; // never wipe tracking state on an empty or failed read
		const optedOut = await listOptedOutIds();
		const candidates = linked.filter((a) => !optedOut.has(a.discordId));
		// Only members still on the server are tracked; people who left drop off the panel and feed.
		const members = await serverMembers(
			client,
			candidates.map((a) => a.discordId)
		);
		const accounts = members ? candidates.filter((a) => members.has(a.discordId)) : candidates;
		await removeTrackedPlayersNotIn(accounts.map((a) => a.discordId));
		await purgeTrackingData([...optedOut]); // also catches opt-outs made on the website
		// Hourly is enough. Skipped when the member list could not be read: nobody may look gone by mistake.
		if (members && Date.now() - lastCleanupAt > CLEANUP_EVERY_MS) {
			lastCleanupAt = Date.now();
			await cleanupInactive(accounts.map((a) => a.discordId))
				.then((n) => n && console.log(`[tracker] deleted stored data of ${n} people gone for 30 days`))
				.catch((e) => console.warn('[tracker] cleanup failed:', e));
		}
		const [trackedBefore, masteriesLoaded, puuidMap] = await Promise.all([getTrackedPlayers(), freshMasteryPuuids(), loadPuuidMap()]);
		const previous = new Map(trackedBefore.map((p) => [p._id, p]));

		for (const linkedAccount of accounts) {
			try {
				// The website's PUUID only works with the website's key; use the tracker key's own.
				const puuid = await trackerPuuid(linkedAccount, 'low', puuidMap);
				if (trackedBefore.some((p) => p.discordId === linkedAccount.discordId && p._id !== puuid)) await removeTrackedPlayersOfMemberExcept(linkedAccount.discordId, puuid);
				if (!puuid) {
					unresolved++;
					continue;
				}
				const account = { ...linkedAccount, puuid };
				const result = await checkAccount(client, data, settings, account, previous.get(puuid));
				checked++;
				posted += result.posted;
				if (result.rankChecked) rankChecks++;
				const displayName = members?.get(linkedAccount.discordId);
				if (displayName) result.player.displayName = displayName;
				if (!isDeepStrictEqual(result.player, previous.get(puuid))) {
					// Re-check: an opt-out may land while this cycle runs, and saving would undo its cleanup.
					if (await isOptedOut(linkedAccount.discordId)) continue;
					await saveTrackedPlayer({ ...result.player, updatedAt: new Date().toISOString() });
				}
				// A failed refresh is retried next cycle and must not count as a tracking error.
				if (!masteriesLoaded.has(puuid))
					await refreshMasteries(puuid, account.discordId).catch((e) => console.warn(`[tracker] masteries of ${account.riotId}:`, e instanceof Error ? e.message : e));
			} catch (error) {
				errors++;
				if (error instanceof RiotApiError && (error.status === 401 || error.status === 403)) {
					if (!authErrorLogged) logInfo(client, '⚠️ LoL tracker paused', 'The Riot API key for tracking is invalid or expired. Set RIOT_API_KEY_TRACKER.');
					authErrorLogged = true;
					return;
				}
				console.warn(`[tracker] ${linkedAccount.riotId}:`, error instanceof Error ? error.message : error);
			}
		}
		authErrorLogged = false;

		if (settings.rankRolesEnabled) await syncRankRoles(client).catch((e) => console.warn('[tracker] rank roles:', e));
	} catch (error) {
		console.error('[tracker] cycle failed:', error);
	} finally {
		running = false;
		lastCycle = { startedAt, durationMs: Date.now() - startedAt, checked, posted, errors, unresolved, rankChecks };
		if (checked || unresolved)
			console.log(
				`[tracker] cycle: ${checked} accounts, ${rankChecks} rank checks, ${unresolved} Riot IDs not found, ${posted} posts, ${errors} errors, ${Math.round(lastCycle.durationMs / 1000)}s`
			);
	}
}

export function startTracker(client: Client): void {
	if (timer) return;
	// Only makes queries faster, so a failure must not stop the tracker.
	void ensureTrackerIndexes().catch((e) => console.warn('[tracker] could not create indexes:', e instanceof Error ? e.message : e));
	const loop = async () => {
		const started = Date.now();
		await runTrackerCycle(client);
		const wait = Math.max(config.trackerIntervalSec * 1000 - (Date.now() - started), 30_000);
		timer = setTimeout(loop, wait);
	};
	timer = setTimeout(loop, 15_000);

	const refreshPanel = async () => {
		if (authErrorLogged) return; // tracking is paused; don't stamp old data as fresh
		await refreshInfoPanel(client).catch((e) => console.warn('[tracker] infopanel:', e));
	};
	cron.schedule(`*/${INFO_PANEL_EVERY_MIN} * * * *`, refreshPanel, { timezone: 'Europe/Berlin', noOverlap: true, name: 'lol-infopanel' });
}

/** Applies an opt-out right away instead of waiting for the next cycle. */
export async function applyOptOut(client: Client, discordId: string): Promise<void> {
	await purgeTrackingData([discordId]);
	const settings = await getTrackerSettings();
	const roleIds = Object.values(settings.rankRoleIds);
	if (roleIds.length) {
		const guild = await client.guilds.fetch(config.guildId).catch(() => null);
		const member = await guild?.members.fetch(discordId).catch(() => null);
		const held = roleIds.filter((id) => member?.roles.cache.has(id));
		if (member && held.length) await member.roles.remove(held, 'LauchManager: LoL tracking turned off').catch(() => null);
	}
	if (settings.infoChannelId) await refreshInfoPanel(client).catch((e) => console.warn('[tracker] infopanel:', e));
}
