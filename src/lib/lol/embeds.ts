/** Embeds for the LoL features: LP feed, infopanel, profile, scoreboard, team analysis. */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import type { RiotMatch, RiotMatchParticipant } from '../../types.js';
import { championIconUrl, profileIconUrl, type Champion, type StaticData } from '../ddragon.js';
import { championEmoji, itemEmoji, positionEmoji, rankEmoji, runeEmoji, spellEmoji } from '../emojis.js';
import { formatRank, isApex, queueName, queueTypeLabel, rankScore, type LeagueEntry, type Mastery } from '../riotTracker.js';
import { cs, formatDuration, formatNumber, itemsOf, keystoneOf, killParticipation, isRemake, playerName, secondaryTreeOf, teamPlayers } from './matches.js';
import type { ChampionRankingEntry } from './mastery.js';
import type { LpChange, StoredEntry } from './store.js';

export const COLOR_WIN = 0x2ecc71;
export const COLOR_LOSS = 0xe74c3c;
export const COLOR_NEUTRAL = 0x8bc34a; // Lauchgrün
export const COLOR_REMAKE = 0x95a5a6;

const SEP = ' **|** ';

function rankWithEmoji(e: Pick<StoredEntry, 'tier' | 'rank' | 'leaguePoints'> | null | undefined): string {
	const em = rankEmoji(e?.tier);
	return `${em ? `${em} ` : ''}${formatRank(e)}`;
}

export function buildLine(data: StaticData, p: RiotMatchParticipant): string {
	return itemsOf(p)
		.filter(Boolean)
		.map((id) => itemEmoji(data, id))
		.join(' ');
}

/** Button ids carry the participant slot (0-9), not the puuid: custom ids max out at 100 chars. */
export function feedButtons(matchId: string, slot: number, liveUrl?: string): ActionRowBuilder<ButtonBuilder> {
	const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder().setCustomId(`lol:mh:${matchId}:${slot}:overview`).setLabel('See match stats').setStyle(ButtonStyle.Secondary).setEmoji('📊')
	);
	if (liveUrl) row.addComponents(new ButtonBuilder().setURL(liveUrl).setLabel('Watch live on Twitch').setStyle(ButtonStyle.Link).setEmoji('🟣'));
	return row;
}

// ─── LP feed ────────────────────────────────────────────────────────────────

export function buildLpFeedEmbed(opts: {
	data: StaticData;
	match: RiotMatch;
	player: RiotMatchParticipant;
	change: LpChange;
	displayName: string;
	avatarUrl?: string;
	highlights?: string[];
}): EmbedBuilder {
	const { data, match, player: p, change, displayName } = opts;
	const queue = queueTypeLabel(change.queueType);
	const riotId = playerName(p);
	const remake = isRemake(match);

	let title: string;
	if (change.from === null || !change.from.tier) title = `${riotId} finished placements (${queue})`;
	else if (change.delta === null) title = `${riotId} played ${queue}`;
	else if (change.delta > 0) title = `${riotId} gained ${change.delta} LP (${queue})`;
	else if (change.delta < 0) title = `${riotId} lost ${-change.delta} LP (${queue})`;
	else title = `${riotId} kept their LP (${queue})`;
	if (change.games > 1) title += ` · ${change.games} games`;

	const rankLine = change.from?.tier ? `${rankWithEmoji(change.from)} → ${rankWithEmoji(change.to)}` : rankWithEmoji(change.to);

	const kp = Math.round(killParticipation(match, p) * 100);
	const result = remake ? 'Remake' : p.win ? 'Victory' : 'Defeat';
	const summary = [
		`${championEmoji(data, p.championId ?? p.championName)}`,
		`${p.kills}/${p.deaths}/${p.assists}`,
		`${kp}% KP`,
		`${cs(p)} cs`,
		`Level ${p.champLevel}`,
		formatDuration(match.info.gameDuration),
		`**${result}**`,
	].join(SEP);

	const champ = data.championsByKey.get(p.championId ?? -1) ?? data.championsById.get(p.championName.toLowerCase());
	const embed = new EmbedBuilder()
		.setColor(remake ? COLOR_REMAKE : p.win ? COLOR_WIN : COLOR_LOSS)
		.setAuthor({ name: displayName, iconURL: opts.avatarUrl })
		.setTitle(title)
		.setDescription(`${opts.highlights?.length ? `${opts.highlights.join(' · ')}\n` : ''}${rankLine}`)
		.addFields({ name: 'Game summary', value: summary }, { name: 'Build:', value: buildLine(data, p) || '—' })
		.setFooter({ text: 'Generated' })
		.setTimestamp(new Date(match.info.gameEndTimestamp ?? Date.now()));
	if (champ) embed.setThumbnail(championIconUrl(data.version, champ.id));
	return embed;
}

// ─── Infopanel ──────────────────────────────────────────────────────────────

export type PanelMember = {
	discordId: string;
	displayName: string | null;
	riotId: string;
	solo: StoredEntry | null;
	flex: StoredEntry | null;
	lastChange: LpChange | null;
	inGame: { queueId: number; championId: number; startedAt: number } | null;
	/** Twitch channel, only while live and allowed by the member. */
	liveUrl?: string;
};

export type PanelGroup = { name: string; members: PanelMember[] };

const TIER_ORDER_DESC = ['CHALLENGER', 'GRANDMASTER', 'MASTER', 'DIAMOND', 'EMERALD', 'PLATINUM', 'GOLD', 'SILVER', 'BRONZE', 'IRON'];
const DIVISION_NUMBER: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4 };

function mainEntry(m: PanelMember): StoredEntry | null {
	return m.solo?.tier ? m.solo : m.flex?.tier ? m.flex : null;
}

/** "▲+20" / "▼-19" for an LP change in the last 24 hours, else "". */
function recentChange(m: PanelMember): string {
	const c = m.lastChange;
	if (!c || c.delta === null || Date.now() - Date.parse(c.at) > 24 * 3600 * 1000) return '';
	return c.delta >= 0 ? ` ▲+${c.delta}` : ` ▼${c.delta}`;
}

/** Short rank without tier name (the tier is the section header): "2 · 54 LP" or "612 LP". */
function shortRank(e: StoredEntry): string {
	return isApex(e.tier) ? `${e.leaguePoints} LP` : `${DIVISION_NUMBER[e.rank] ?? e.rank} · ${e.leaguePoints} LP`;
}

const TIER_SHORT: Record<string, string> = {
	IRON: 'I',
	BRONZE: 'B',
	SILVER: 'S',
	GOLD: 'G',
	PLATINUM: 'P',
	EMERALD: 'E',
	DIAMOND: 'D',
	MASTER: 'M',
	GRANDMASTER: 'GM',
	CHALLENGER: 'C',
};

/** "D4 97 LP" / "M 825 LP": text only, a rank emoji would cost 30 characters per line. */
function rankTag(m: PanelMember): string {
	const e = mainEntry(m);
	if (!e) return 'Unranked';
	return `${TIER_SHORT[e.tier] ?? e.tier}${isApex(e.tier) ? '' : (DIVISION_NUMBER[e.rank] ?? e.rank)} ${e.leaguePoints} LP${m.solo?.tier ? '' : ' (Flex)'}${recentChange(m)}`;
}

function inGameLine(data: StaticData, m: PanelMember, withRank: boolean): string {
	const g = m.inGame!;
	const mins = Math.max(0, Math.round((Date.now() - g.startedAt) / 60000));
	return `<@${m.discordId}>${withRank ? ` ${rankTag(m)}` : ''} · ${championEmoji(data, g.championId)} ${queueName(g.queueId).replace(/^Ranked /, '')} · ${mins} min${m.liveUrl ? ` · [🟣 **LIVE**](${m.liveUrl})` : ''}`;
}

function memberLine(m: PanelMember, withTier: boolean): string {
	const e = mainEntry(m);
	const live = m.inGame ? ' 🔴' : '';
	if (!e) return `<@${m.discordId}> ${rankEmoji(null)} Unranked${live}`;
	const rank = withTier ? `${rankEmoji(e.tier)} ${formatRank(e)}` : shortRank(e);
	const flexOnly = !m.solo?.tier ? ' (Flex)' : '';
	return `<@${m.discordId}> ${rank}${flexOnly}${recentChange(m)}${live}`;
}

function avgRank(members: PanelMember[]): string | null {
	const scores = members.map(mainEntry).filter((e): e is StoredEntry => Boolean(e));
	if (!scores.length) return null;
	const tiers = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
	const divs = ['IV', 'III', 'II', 'I'];
	const toScore = (e: StoredEntry) => (tiers.indexOf(e.tier) >= 7 ? 28 : tiers.indexOf(e.tier) * 4 + divs.indexOf(e.rank));
	const avg = Math.round(scores.reduce((s, e) => s + toScore(e), 0) / scores.length);
	if (avg >= 28) return 'Master+';
	const tier = tiers[Math.floor(avg / 4)];
	return `${tier.charAt(0)}${tier.slice(1).toLowerCase()} ${4 - (avg % 4)}`;
}

const MAX_DESCRIPTION = 4096; // Discord's limit for one embed description

/** Joins lines into texts that each fit one embed description. */
function splitPages(lines: string[]): string[] {
	const pages: string[] = [];
	let current = '';
	for (const line of lines) {
		if (current.length + line.length + 1 > MAX_DESCRIPTION) {
			pages.push(current);
			current = '';
		}
		current += (current ? '\n' : '') + line;
	}
	if (current.trim()) pages.push(current);
	return pages;
}

/** Members sorted into tier sections, unranked collapsed into one line. */
function tierSections(members: PanelMember[]): string[] {
	const lines: string[] = [];
	for (const tier of TIER_ORDER_DESC) {
		const inTier = members.filter((m) => mainEntry(m)?.tier === tier).sort((x, y) => rankScore(mainEntry(y)!) - rankScore(mainEntry(x)!));
		if (!inTier.length) continue;
		lines.push(`${rankEmoji(tier)} **${tier.charAt(0)}${tier.slice(1).toLowerCase()}** · ${inTier.length}`);
		lines.push(...inTier.map((m) => memberLine(m, false)));
	}
	const unranked = members.filter((m) => !mainEntry(m));
	if (unranked.length) lines.push(`${rankEmoji(null)} **Unranked** · ${unranked.length}`, unranked.map((m) => `<@${m.discordId}>`).join(' '));
	return lines;
}

/**
 * Compact panel: who is in game on top with their rank, then everyone else by
 * tier. While a tournament has teams, the teams are listed in full instead. One embed if it fits, else the in-game list
 * gets its own embed and the member list is split at the description limit;
 * pack them into messages with packEmbedsIntoMessages.
 */
export function buildInfoPanelEmbeds(data: StaticData, groups: PanelGroup[], meta: { refreshedEveryMin: number; inGameCount: number }): EmbedBuilder[] {
	const all = groups.flatMap((g) => g.members);
	const teams = groups.filter((g) => g.members.length);
	const byTeam = teams.length > 1;
	const playing = all.filter((m) => m.inGame);
	const inGame = playing.length ? [`🔴 **In game now** · ${playing.length}`, ...playing.map((m) => inGameLine(data, m, !byTeam)), ''] : [];
	const lines: string[] = [];

	if (byTeam) {
		for (const g of teams) {
			const avg = avgRank(g.members);
			lines.push(`**${g.name}**${avg ? ` · Avg ${avg}` : ''}`, ...g.members.map((m) => memberLine(m, true)), '');
		}
	} else {
		lines.push(...tierSections(all.filter((m) => !m.inGame)));
	}

	const whole = [...inGame, ...lines];
	const pages = whole.join('\n').length <= MAX_DESCRIPTION ? splitPages(whole) : [...splitPages(inGame), ...splitPages(lines)];
	if (!pages.length) pages.push('*No linked accounts yet.*');

	return pages.map((text, i) => {
		const embed = new EmbedBuilder().setColor(COLOR_NEUTRAL).setDescription(text);
		if (i === 0) embed.setTitle('📋 Information Panel');
		if (i === pages.length - 1) {
			embed
				.setFooter({ text: `${all.length} tracked · ${meta.inGameCount} in game · ▲▼ = LP change in the last 24 h · updates every ${meta.refreshedEveryMin} min` })
				.setTimestamp(new Date());
		}
		return embed;
	});
}

const MESSAGE_CHAR_BUDGET = 5800; // Discord: 6000 characters across all embeds of one message

function embedLength(e: EmbedBuilder): number {
	const j = e.toJSON();
	return (j.title?.length ?? 0) + (j.description?.length ?? 0) + (j.footer?.text.length ?? 0) + (j.fields ?? []).reduce((n, f) => n + f.name.length + f.value.length, 0);
}

/** Groups embeds into as few messages as Discord's limits allow (6000 chars, 10 embeds). */
export function packEmbedsIntoMessages(embeds: EmbedBuilder[]): EmbedBuilder[][] {
	const messages: EmbedBuilder[][] = [];
	let current: EmbedBuilder[] = [];
	let size = 0;
	for (const e of embeds) {
		const len = embedLength(e);
		if (current.length && (size + len > MESSAGE_CHAR_BUDGET || current.length >= 10)) {
			messages.push(current);
			current = [];
			size = 0;
		}
		current.push(e);
		size += len;
	}
	if (current.length) messages.push(current);
	return messages;
}

// ─── Profile ────────────────────────────────────────────────────────────────

export function buildProfileEmbed(opts: {
	data: StaticData;
	riotId: string;
	discordId: string | null;
	level: number;
	profileIconId: number;
	entries: LeagueEntry[];
	masteries: Mastery[];
	recent: { match: RiotMatch; p: RiotMatchParticipant }[];
	inGame: { queueId: number; championId: number; startedAt: number } | null;
}): EmbedBuilder {
	const { data } = opts;
	const rankField = (queueType: string) => {
		const e = opts.entries.find((x) => x.queueType === queueType);
		if (!e) return `${rankEmoji(null)} Unranked`;
		const games = e.wins + e.losses;
		const wr = games ? Math.round((e.wins / games) * 100) : 0;
		return `${rankWithEmoji(e)}\n${e.wins}W ${e.losses}L · ${wr}% WR${e.hotStreak ? ' · 🔥' : ''}`;
	};

	const masteryLines = opts.masteries.map(
		(m, i) =>
			`${i + 1}. ${championEmoji(data, m.championId)} **${data.championsByKey.get(m.championId)?.name ?? m.championId}** · Lvl ${m.championLevel} · ${formatNumber(m.championPoints)}`
	);

	const recentLines = opts.recent.map(({ match, p }) => {
		const res = isRemake(match) ? '⚪' : p.win ? '🟢' : '🔴';
		const ago = relativeAgo(match.info.gameEndTimestamp ?? match.info.gameCreation);
		return `${res} ${championEmoji(data, p.championId ?? p.championName)} ${p.kills}/${p.deaths}/${p.assists} · ${cs(p)} cs · ${queueName(match.info.queueId)} · ${ago}`;
	});

	// Champion stats over the recent games
	const champStats = new Map<number, { games: number; wins: number }>();
	for (const { p } of opts.recent) {
		const key = p.championId ?? 0;
		const s = champStats.get(key) ?? { games: 0, wins: 0 };
		s.games++;
		if (p.win) s.wins++;
		champStats.set(key, s);
	}

	const embed = new EmbedBuilder()
		.setColor(COLOR_NEUTRAL)
		.setAuthor({ name: `${opts.riotId} · Level ${opts.level}`, iconURL: profileIconUrl(data.version, opts.profileIconId) })
		.setThumbnail(profileIconUrl(data.version, opts.profileIconId))
		.setDescription(
			[
				opts.discordId ? `Linked to <@${opts.discordId}>` : null,
				opts.inGame
					? `🔴 **In game:** ${queueName(opts.inGame.queueId)} as ${championEmoji(data, opts.inGame.championId)} (${Math.round((Date.now() - opts.inGame.startedAt) / 60000)} min)`
					: null,
			]
				.filter(Boolean)
				.join('\n') || null
		)
		.addFields(
			{ name: 'Solo/Duo', value: rankField('RANKED_SOLO_5x5'), inline: true },
			{ name: 'Flex', value: rankField('RANKED_FLEX_SR'), inline: true },
			{ name: '​', value: '​', inline: true },
			{ name: 'Top champions (mastery)', value: masteryLines.join('\n') || '—' },
			{ name: `Recent games`, value: recentLines.join('\n') || '—' }
		)
		.setFooter({ text: 'LauchManager' })
		.setTimestamp(new Date());
	return embed;
}

function relativeAgo(ts: number): string {
	const mins = Math.round((Date.now() - ts) / 60000);
	if (mins < 60) return `${mins}m ago`;
	const hours = Math.round(mins / 60);
	if (hours < 48) return `${hours}h ago`;
	return `${Math.round(hours / 24)}d ago`;
}

// ─── Champion ranking ───────────────────────────────────────────────────────

const CHAMPION_TOP = 10;

export function buildChampionRankingEmbed(opts: {
	data: StaticData;
	champion: Champion;
	entries: ChampionRankingEntry[];
	callerId: string;
	loaded: number;
	tracked: number;
}): EmbedBuilder {
	const { data, champion, entries } = opts;
	const line = (e: ChampionRankingEntry, i: number) =>
		`${['🥇', '🥈', '🥉'][i] ?? `\`${String(i + 1).padStart(2)}.\``} <@${e.discordId}> · **${e.points.toLocaleString('en-US')}** · Lvl ${e.level} · <t:${Math.floor(e.lastPlayed / 1000)}:R>`;
	const lines = entries.slice(0, CHAMPION_TOP).map(line);
	const own = entries.findIndex((e) => e.discordId === opts.callerId);
	if (own >= CHAMPION_TOP) lines.push('', line(entries[own], own));

	const footer = [`${entries.length} of ${opts.loaded} linked players have played ${champion.name}`, 'Mastery updates once a day'];
	if (opts.loaded < opts.tracked) footer.push(`still loading ${opts.tracked - opts.loaded} players`);
	return new EmbedBuilder()
		.setColor(COLOR_NEUTRAL)
		.setTitle(`Top ${champion.name} players on this server`)
		.setThumbnail(championIconUrl(data.version, champion.id))
		.setDescription(lines.join('\n') || (opts.loaded ? `*Nobody here has played ${champion.name} yet.*` : '*Mastery data is still loading. Try again in a few minutes.*'))
		.setFooter({ text: footer.join(' · ') });
}

// ─── Match scoreboard ───────────────────────────────────────────────────────

export type ScoreboardView = 'overview' | 'builds' | 'damage';

function shortName(p: RiotMatchParticipant, max = 14): string {
	const name = p.riotIdGameName || p.summonerName || '?';
	return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

function teamHeader(match: RiotMatch, teamId: number): string {
	const players = match.info.participants.filter((p) => p.teamId === teamId);
	const win = players[0]?.win;
	const k = players.reduce((s, p) => s + p.kills, 0);
	const d = players.reduce((s, p) => s + p.deaths, 0);
	const a = players.reduce((s, p) => s + p.assists, 0);
	const gold = players.reduce((s, p) => s + p.goldEarned, 0);
	const side = teamId === 100 ? 'Blue Team' : 'Red Team';
	return `${side} – ${isRemake(match) ? 'Remake' : win ? 'Win' : 'Defeat'} · ${k}/${d}/${a} · ${formatNumber(gold)} gold`;
}

function scoreboardLine(data: StaticData, match: RiotMatch, p: RiotMatchParticipant, view: ScoreboardView, highlight: string | null): string {
	const name = p.puuid === highlight ? `__**${shortName(p)}**__` : `**${shortName(p)}**`;
	if (view === 'builds') return `${championEmoji(data, p.championId ?? p.championName)} ${name}\n${buildLine(data, p) || '—'}`;
	if (view === 'damage') {
		const maxDmg = Math.max(...match.info.participants.map((x) => x.totalDamageDealtToChampions), 1);
		const bar = '█'.repeat(Math.max(1, Math.round((p.totalDamageDealtToChampions / maxDmg) * 10)));
		return `${championEmoji(data, p.championId ?? p.championName)} ${name} \`${bar.padEnd(10, '░')}\` ${formatNumber(p.totalDamageDealtToChampions)} dmg · ${formatNumber(p.totalDamageTaken)} taken · ${p.visionScore} vis`;
	}
	const keystone = keystoneOf(p);
	const secondary = secondaryTreeOf(p);
	const icons = [
		positionEmoji(p.teamPosition || null),
		championEmoji(data, p.championId ?? p.championName),
		spellEmoji(data, p.summoner1Id ?? 0),
		spellEmoji(data, p.summoner2Id ?? 0),
		keystone ? runeEmoji(data, keystone) : '',
		secondary ? runeEmoji(data, secondary) : '',
	]
		.filter(Boolean)
		.join('');
	const kp = Math.round(killParticipation(match, p) * 100);
	return `${icons} ${name} ${p.kills}/${p.deaths}/${p.assists} · ${kp}% · ${cs(p)} cs · ${formatNumber(p.goldEarned)}g`;
}

export function buildScoreboardEmbeds(data: StaticData, match: RiotMatch, view: ScoreboardView, highlightPuuid: string | null): EmbedBuilder[] {
	const focus = match.info.participants.find((p) => p.puuid === highlightPuuid);
	const date = new Date(match.info.gameEndTimestamp ?? match.info.gameCreation);
	const title = `${focus ? `${playerName(focus)} - ` : ''}${queueName(match.info.queueId)} · ${formatDuration(match.info.gameDuration)}`;

	return [100, 200].map((teamId, i) => {
		const players = teamPlayers(match, teamId);
		const win = players[0]?.win;
		const bans = match.info.teams?.find((t) => t.teamId === teamId)?.bans?.filter((b) => b.championId > 0) ?? [];
		const lines = players.map((p) => scoreboardLine(data, match, p, view, highlightPuuid));
		const embed = new EmbedBuilder()
			.setColor(isRemake(match) ? COLOR_REMAKE : win ? COLOR_WIN : COLOR_LOSS)
			.setDescription(`**${teamHeader(match, teamId)}**\n${lines.join('\n')}${bans.length ? `\nBans: ${bans.map((b) => championEmoji(data, b.championId)).join(' ')}` : ''}`);
		if (i === 0) embed.setTitle(title);
		if (i === 1) embed.setFooter({ text: `${match.metadata.matchId} · Patch ${(match.info.gameVersion ?? '').split('.').slice(0, 2).join('.')}` }).setTimestamp(date);
		return embed;
	});
}

export function scoreboardButtons(matchId: string, slot: number | null, active: ScoreboardView): ActionRowBuilder<ButtonBuilder> {
	const btn = (view: ScoreboardView, label: string, icon: string) =>
		new ButtonBuilder()
			.setCustomId(`lol:mh:${matchId}:${slot ?? '-'}:${view}`)
			.setLabel(label)
			.setEmoji(icon)
			.setStyle(view === active ? ButtonStyle.Primary : ButtonStyle.Secondary)
			.setDisabled(view === active);
	return new ActionRowBuilder<ButtonBuilder>().addComponents(btn('overview', 'Scoreboard', '📋'), btn('builds', 'Items', '📚'), btn('damage', 'Damage', '⚔️'));
}

// ─── Team analysis ──────────────────────────────────────────────────────────

export type AnalysisChamp = { championId: number; games: number; wins: number; kills: number; deaths: number; assists: number; mastery: number };
export type AnalysisPlayer = {
	role: string;
	riotId: string;
	found: boolean;
	rank: LeagueEntry | null;
	totalGames: number;
	champs: AnalysisChamp[];
};

const ROLE_POSITION: Record<string, string> = { Top: 'TOP', Jng: 'JUNGLE', Mid: 'MIDDLE', Adc: 'BOTTOM', Sup: 'UTILITY' };

export function banScore(c: AnalysisChamp, totalGames: number): number {
	const share = totalGames ? c.games / totalGames : 0;
	const wr = c.games ? c.wins / c.games : 0;
	const masteryBonus = Math.min(c.mastery / 500_000, 1) * 0.25;
	// Played a lot AND winning matters most; few games pull the win rate towards 50%.
	const smoothedWr = (c.wins + 1.5) / (c.games + 3);
	return share * (0.4 + smoothedWr * 1.6) + masteryBonus + Math.min(c.games, 10) * 0.02;
}

export function buildTeamAnalysisEmbeds(data: StaticData, players: AnalysisPlayer[], gamesPerPlayer: number): EmbedBuilder[] {
	const lines = players.map((pl) => {
		const head = `${positionEmoji(ROLE_POSITION[pl.role])} **${pl.role}** : ${pl.riotId} · ${pl.found ? rankWithEmoji(pl.rank) : '❓ not found'}`;
		if (!pl.found) return head;
		const champs = pl.champs.slice(0, 3).map((c) => {
			const wr = c.games ? Math.round((c.wins / c.games) * 100) : 0;
			return `→ ${championEmoji(data, c.championId)} ${c.games ? `${c.games}g ${wr}% WR` : 'no recent games'}${c.mastery ? ` · ${formatNumber(c.mastery)}` : ''}`;
		});
		return `${head}\n${champs.join('  ') || '→ no data'}`;
	});

	const candidates = players.flatMap((pl) => pl.champs.map((c) => ({ pl, c, score: banScore(c, pl.totalGames) })));
	candidates.sort((a, b) => b.score - a.score);
	const seen = new Set<number>();
	const bans = candidates.filter(({ c }) => (seen.has(c.championId) ? false : (seen.add(c.championId), true))).slice(0, 3);

	const banLines = bans.map(({ pl, c }, i) => {
		const wr = c.games ? Math.round((c.wins / c.games) * 100) : 0;
		const kda = c.deaths ? ((c.kills + c.assists) / c.deaths).toFixed(2) : 'Perfect';
		const otp = pl.totalGames ? Math.round((c.games / pl.totalGames) * 100) : 0;
		const label = ['First', 'Second', 'Third'][i];
		return `**${label} ban:** ${championEmoji(data, c.championId)} **${data.championsByKey.get(c.championId)?.name ?? c.championId}** · ${pl.role} · ${c.games}g ${wr}% WR · KDA ${kda}${otp >= 50 ? ` · OTP ${otp}%` : ''}${c.mastery ? ` · ${formatNumber(c.mastery)} mastery` : ''}`;
	});

	return [
		new EmbedBuilder()
			.setColor(COLOR_NEUTRAL)
			.setTitle('Custom Team Analysis')
			.setDescription(lines.join('\n\n'))
			.setFooter({ text: `Based on the last ${gamesPerPlayer} ranked games per player + champion mastery` }),
		new EmbedBuilder()
			.setColor(0xf0ad4e)
			.setTitle('Ban recommendation')
			.setDescription(`${banLines.join('\n') || 'Not enough data.'}\n\n-# Please reconsider these recommendations — they only look at recent games.`),
	];
}
