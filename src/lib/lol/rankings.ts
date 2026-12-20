/**
 * Leaderboards (one set of messages, edited every hour) and weekly / monthly
 * ranked recaps. Both read only what the tracker already stored
 * (lol_tracked_players, lol_lp_history), so they cost no Riot API calls.
 */
import cron, { type ScheduledTask } from 'node-cron';
import { EmbedBuilder, type Client, type GuildTextBasedChannel, type Message } from 'discord.js';
import { getDb } from '../mongo.js';
import { rankEmoji } from '../emojis.js';
import { formatRank, isApex, queueTypeLabel, rankScore } from '../riotTracker.js';
import { COLOR_NEUTRAL, packEmbedsIntoMessages } from './embeds.js';
import { listOptedOutIds } from './optout.js';
import { getTrackedPlayers, getTrackerSettings, updateTrackerSettings, type StoredEntry, type TrackedPlayer } from './store.js';

const gamesLabel = (n: number) => `${n} ${n === 1 ? 'game' : 'games'}`;

const TIMEZONE = 'Europe/Berlin';
const LEADERBOARD_REFRESH_MS = 60 * 60 * 1000;
const TOP = 10;
const RECAP_TOP = 5;
const MIN_WINRATE_GAMES = 20;

// ─── Time helpers (Europe/Berlin) ───────────────────────────────────────────

function berlinParts(d: Date) {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE, year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short', hour12: false })
			.formatToParts(d)
			.map((p) => [p.type, p.value])
	);
	const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday);
	return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), weekday };
}

/** UTC instant of 00:00 Berlin time on the given Berlin calendar day. */
function berlinMidnight(year: number, month: number, day: number): Date {
	const guess = new Date(Date.UTC(year, month - 1, day));
	const berlin = new Date(guess.toLocaleString('en-US', { timeZone: TIMEZONE }));
	const utc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
	return new Date(guess.getTime() - (berlin.getTime() - utc.getTime()));
}

export function startOfWeek(d: Date): Date {
	const p = berlinParts(d);
	return berlinMidnight(p.year, p.month, p.day - p.weekday);
}

export function startOfMonth(d: Date): Date {
	const p = berlinParts(d);
	return berlinMidnight(p.year, p.month, 1);
}

export function previousPeriod(kind: 'week' | 'month', now = new Date()): { start: Date; end: Date } {
	if (kind === 'week') {
		const end = startOfWeek(now);
		return { start: startOfWeek(new Date(end.getTime() - 12 * 3600 * 1000)), end };
	}
	const end = startOfMonth(now);
	return { start: startOfMonth(new Date(end.getTime() - 12 * 3600 * 1000)), end };
}

const dateLabel = (d: Date) => d.toLocaleDateString('de-DE', { timeZone: TIMEZONE, day: '2-digit', month: '2-digit', year: 'numeric' });

// ─── Data ───────────────────────────────────────────────────────────────────

type HistoryRow = { discordId: string; queueType: string; delta: number | null; games: number; from: StoredEntry | null; to: StoredEntry; at: string };

async function historyBetween(start: Date, end: Date): Promise<HistoryRow[]> {
	const db = await getDb();
	return db
		.collection<HistoryRow>('lol_lp_history')
		.find({ at: { $gte: start.toISOString(), $lt: end.toISOString() } })
		.toArray();
}

async function currentPlayers(): Promise<TrackedPlayer[]> {
	const [players, optedOut] = await Promise.all([getTrackedPlayers(), listOptedOutIds()]);
	return players.filter((p) => !optedOut.has(p.discordId));
}

type PlayerQueueStat = { discordId: string; riotId: string; queueType: string; lp: number; games: number; promotions: number; demotions: number };

function aggregate(rows: HistoryRow[], riotIds: Map<string, string>): PlayerQueueStat[] {
	const stats = new Map<string, PlayerQueueStat>();
	for (const r of rows) {
		if (!riotIds.has(r.discordId)) continue; // left the server or opted out since
		const key = `${r.discordId}:${r.queueType}`;
		const s = stats.get(key) ?? { discordId: r.discordId, riotId: riotIds.get(r.discordId)!, queueType: r.queueType, lp: 0, games: 0, promotions: 0, demotions: 0 };
		s.lp += r.delta ?? 0;
		s.games += r.games;
		// Division changes count too (Platinum 3 -> Platinum 4); Master+ has no divisions.
		if (r.from?.tier && (r.from.tier !== r.to.tier || (!isApex(r.to.tier) && r.from.rank !== r.to.rank))) {
			if ((r.delta ?? 0) > 0) s.promotions++;
			else s.demotions++;
		}
		stats.set(key, s);
	}
	return [...stats.values()];
}

// ─── Leaderboards ───────────────────────────────────────────────────────────

const MEDALS = ['🥇', '🥈', '🥉'];
const place = (i: number) => MEDALS[i] ?? `\`${String(i + 1).padStart(2)}.\``;
const who = (p: { discordId: string }) => `<@${p.discordId}>`;
const rankText = (e: StoredEntry) => `${rankEmoji(e.tier)} ${formatRank(e)}`;

function board(title: string, lines: string[], empty = '*Nobody yet.*'): EmbedBuilder {
	return new EmbedBuilder()
		.setColor(COLOR_NEUTRAL)
		.setTitle(title)
		.setDescription(lines.length ? lines.join('\n') : empty);
}

export async function buildLeaderboardEmbeds(now = new Date()): Promise<EmbedBuilder[]> {
	const players = await currentPlayers();
	const weekStart = startOfWeek(now);
	const weekly = aggregate(await historyBetween(weekStart, now), new Map(players.map((p) => [p.discordId, p.riotId])));

	const ranked = (queueType: string) =>
		players
			.filter((p) => p.entries[queueType]?.tier)
			.sort((a, b) => rankScore(b.entries[queueType]) - rankScore(a.entries[queueType]))
			.slice(0, TOP)
			.map((p, i) => `${place(i)} ${who(p)} · ${rankText(p.entries[queueType])}`);

	const perPlayer = new Map<string, { discordId: string; lp: number; games: number }>();
	for (const s of weekly) {
		const t = perPlayer.get(s.discordId) ?? { discordId: s.discordId, lp: 0, games: 0 };
		t.lp += s.lp;
		t.games += s.games;
		perPlayer.set(s.discordId, t);
	}
	const week = [...perPlayer.values()];

	const climbers = week
		.filter((s) => s.lp > 0)
		.sort((a, b) => b.lp - a.lp)
		.slice(0, TOP)
		.map((s, i) => `${place(i)} ${who(s)} · **+${s.lp} LP** · ${gamesLabel(s.games)}`);
	const losers = week
		.filter((s) => s.lp < 0)
		.sort((a, b) => a.lp - b.lp)
		.slice(0, TOP)
		.map((s, i) => `${place(i)} ${who(s)} · **${s.lp} LP** · ${gamesLabel(s.games)}`);
	const grinders = week
		.filter((s) => s.games > 0)
		.sort((a, b) => b.games - a.games)
		.slice(0, TOP)
		.map((s, i) => `${place(i)} ${who(s)} · **${gamesLabel(s.games)}**`);

	const winrate = players
		.map((p) => {
			const e = p.entries['RANKED_SOLO_5x5'];
			const games = e ? e.wins + e.losses : 0;
			return { p, games, wr: games ? e!.wins / games : 0 };
		})
		.filter((x) => x.games >= MIN_WINRATE_GAMES)
		.sort((a, b) => b.wr - a.wr || b.games - a.games)
		.slice(0, TOP)
		.map((x, i) => `${place(i)} ${who(x.p)} · **${Math.round(x.wr * 100)}%** · ${gamesLabel(x.games)}`);

	const seasonGames = players
		.map((p) => ({ p, games: Object.values(p.entries).reduce((s, e) => s + e.wins + e.losses, 0) }))
		.filter((x) => x.games > 0)
		.sort((a, b) => b.games - a.games)
		.slice(0, TOP)
		.map((x, i) => `${place(i)} ${who(x.p)} · **${gamesLabel(x.games)}**`);

	const streaks = players
		.flatMap((p) => Object.entries(p.streaks ?? {}).map(([queueType, n]) => ({ p, queueType, n })))
		.filter((x) => x.n >= 2)
		.sort((a, b) => b.n - a.n)
		.slice(0, TOP)
		.map((x, i) => `${place(i)} ${who(x.p)} · **${x.n} wins** · ${queueTypeLabel(x.queueType)}`);

	const embeds = [
		board('🏆 Solo/Duo ranking', ranked('RANKED_SOLO_5x5')),
		board('🏆 Flex ranking', ranked('RANKED_FLEX_SR')),
		board('📈 LP gained this week', climbers),
		board('📉 LP lost this week', losers),
		board('🎮 Most ranked games this week', grinders),
		board('🔥 Current win streaks', streaks, '*No streaks of 2+ wins right now.*'),
		board(`🎯 Best Solo/Duo win rate (min. ${MIN_WINRATE_GAMES} games)`, winrate),
		board('⏱️ Most ranked games this season', seasonGames),
	];
	embeds[embeds.length - 1].setFooter({ text: `This week = since Monday 00:00 · Refreshed every hour · Last update` }).setTimestamp(now);
	return embeds;
}

async function textChannel(client: Client, id: string | null): Promise<GuildTextBasedChannel | null> {
	if (!id) return null;
	const ch = await client.channels.fetch(id).catch(() => null);
	return ch && ch.isTextBased() && !ch.isDMBased() ? (ch as GuildTextBasedChannel) : null;
}

let leaderboardQueue: Promise<void> = Promise.resolve();

/** Serialized: the hourly refresh and /tracker leaderboard must not both post a fresh message set. */
export function refreshLeaderboards(client: Client): Promise<void> {
	const run = leaderboardQueue.then(() => doRefreshLeaderboards(client));
	leaderboardQueue = run.catch(() => undefined);
	return run;
}

async function doRefreshLeaderboards(client: Client): Promise<void> {
	const settings = await getTrackerSettings();
	const channel = await textChannel(client, settings.leaderboardChannelId);
	if (!channel) return;
	const messages = packEmbedsIntoMessages(await buildLeaderboardEmbeds());

	const ids = [...settings.leaderboardMessageIds];
	const keep: string[] = [];
	for (let i = 0; i < messages.length; i++) {
		let msg: Message | null = ids[i] ? await channel.messages.fetch(ids[i]).catch(() => null) : null;
		if (msg) await msg.edit({ embeds: messages[i] });
		else msg = await channel.send({ embeds: messages[i], allowedMentions: { parse: [] } });
		keep.push(msg.id);
	}
	for (const extra of ids.slice(messages.length)) await channel.messages.delete(extra).catch(() => null);
	if (keep.join() !== ids.join()) await updateTrackerSettings({ leaderboardMessageIds: keep });
}

// ─── Recaps ─────────────────────────────────────────────────────────────────

export async function buildRecapEmbed(kind: 'week' | 'month', start: Date, end: Date, preview = false): Promise<EmbedBuilder> {
	const players = await currentPlayers();
	const stats = aggregate(await historyBetween(start, end), new Map(players.map((p) => [p.discordId, p.riotId])));
	const line = (s: PlayerQueueStat) => {
		const icon = s.lp >= 100 ? '🚀' : s.lp > 0 ? '🔥' : s.lp <= -100 ? '💀' : '📉';
		return `${icon} **${s.lp > 0 ? '+' : ''}${s.lp} LP** : ${who(s)} (${s.riotId}) | ${gamesLabel(s.games)} / ${queueTypeLabel(s.queueType)}`;
	};
	const top = stats
		.filter((s) => s.lp > 0)
		.sort((a, b) => b.lp - a.lp)
		.slice(0, RECAP_TOP);
	const worst = stats
		.filter((s) => s.lp < 0)
		.sort((a, b) => a.lp - b.lp)
		.slice(0, RECAP_TOP);
	const games = stats.reduce((n, s) => n + s.games, 0);
	const promotions = stats.reduce((n, s) => n + s.promotions, 0);
	const demotions = stats.reduce((n, s) => n + s.demotions, 0);
	const activePlayers = new Set(stats.map((s) => s.discordId)).size;
	const busiest = [...stats].sort((a, b) => b.games - a.games)[0];

	const label = kind === 'week' ? 'Weekly' : 'Monthly';
	const lastDay = new Date(end.getTime() - 1);
	return new EmbedBuilder()
		.setColor(COLOR_NEUTRAL)
		.setTitle(`${label} ranked recap${preview ? ' (so far)' : ''}`)
		.setDescription(`Rank changes between **${dateLabel(start)}** and **${dateLabel(lastDay)}**`)
		.addFields(
			{ name: 'Top performers', value: top.map(line).join('\n') || '*Nobody gained LP.*' },
			{ name: 'Worst performers', value: worst.map(line).join('\n') || '*Nobody lost LP.* 🎉' },
			{
				name: 'In numbers',
				value: [
					`🎮 **${games}** ranked games by **${activePlayers}** players`,
					`🎉 **${promotions}** promotions · 📉 **${demotions}** demotions`,
					busiest ? `⏱️ Most games: ${who(busiest)} with **${busiest.games}**` : null,
				]
					.filter(Boolean)
					.join('\n'),
			}
		)
		.setFooter({ text: preview ? 'Updates every hour · the final recap posts Monday 00:05 · last update' : 'LauchManager' })
		.setTimestamp(end);
}

let recapQueue: Promise<void> = Promise.resolve();

/** Serialized so the cron run and the startup catch-up can't both post. */
function postRecap(client: Client, kind: 'week' | 'month'): Promise<void> {
	const run = recapQueue.then(() => doPostRecap(client, kind));
	recapQueue = run.catch(() => undefined);
	return run;
}

async function doPostRecap(client: Client, kind: 'week' | 'month'): Promise<void> {
	const settings = await getTrackerSettings();
	const channel = await textChannel(client, settings.recapChannelId);
	if (!channel) return;
	const { start, end } = previousPeriod(kind);
	const last = kind === 'week' ? settings.lastWeeklyRecapEnd : settings.lastMonthlyRecapEnd;
	if (last && Date.parse(last) >= end.getTime()) return; // already posted
	// Mark first so a crash or restart never posts the same recap twice.
	await updateTrackerSettings(kind === 'week' ? { lastWeeklyRecapEnd: end.toISOString() } : { lastMonthlyRecapEnd: end.toISOString() });
	try {
		const embed = await buildRecapEmbed(kind, start, end);
		await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
	} catch (error) {
		// Not posted: undo the marker so the next startup catch-up tries again.
		await updateTrackerSettings(kind === 'week' ? { lastWeeklyRecapEnd: last } : { lastMonthlyRecapEnd: last });
		throw error;
	}
	console.log(`[recap] posted ${kind} recap ${start.toISOString()} – ${end.toISOString()}`);
	// Keep the running-week message below the newest recap.
	if (settings.recapPreviewMessageId) await channel.messages.delete(settings.recapPreviewMessageId).catch(() => null);
	await updateTrackerSettings({ recapPreviewMessageId: null });
	await doRefreshRecapPreview(client);
}

/** Edits (or posts) the "This week so far" message in the recap channel. */
export function refreshRecapPreview(client: Client): Promise<void> {
	const run = recapQueue.then(() => doRefreshRecapPreview(client));
	recapQueue = run.catch(() => undefined);
	return run;
}

async function doRefreshRecapPreview(client: Client): Promise<void> {
	const settings = await getTrackerSettings();
	const channel = await textChannel(client, settings.recapChannelId);
	if (!channel) return;
	const now = new Date();
	const embed = (await buildRecapEmbed('week', startOfWeek(now), now, true)).setTimestamp(now);
	const existing = settings.recapPreviewMessageId ? await channel.messages.fetch(settings.recapPreviewMessageId).catch(() => null) : null;
	if (existing) {
		await existing.edit({ embeds: [embed] });
		return;
	}
	const msg = await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
	await updateTrackerSettings({ recapPreviewMessageId: msg.id });
}

let leaderboardTimer: NodeJS.Timeout | null = null;
const tasks: ScheduledTask[] = [];

export function startRankings(client: Client): void {
	if (leaderboardTimer) return;
	const refresh = () => {
		void refreshLeaderboards(client).catch((e) => console.warn('[leaderboard] refresh failed:', e));
		void refreshRecapPreview(client).catch((e) => console.warn('[recap] preview refresh failed:', e));
	};
	leaderboardTimer = setInterval(refresh, LEADERBOARD_REFRESH_MS);
	setTimeout(refresh, 60_000);

	const run = (kind: 'week' | 'month') => () => void postRecap(client, kind).catch((e) => console.error(`[recap] ${kind} failed:`, e));
	tasks.push(cron.schedule('5 0 * * 1', run('week'), { timezone: TIMEZONE, noOverlap: true, name: 'lol-weekly-recap' }));
	tasks.push(cron.schedule('10 0 1 * *', run('month'), { timezone: TIMEZONE, noOverlap: true, name: 'lol-monthly-recap' }));
	// The weekly boards reset at Monday 00:00; don't wait up to an hour for the next refresh.
	tasks.push(cron.schedule('1 0 * * 1', refresh, { timezone: TIMEZONE, noOverlap: true, name: 'lol-leaderboard-new-week' }));
	// Catch up if the bot was offline when a recap was due (posts at most the last missed one).
	setTimeout(() => {
		run('week')();
		run('month')();
	}, 90_000);
}
