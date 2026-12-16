/** Embeds for the LoL features: LP feed, infopanel, profile, scoreboard, team analysis. */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import type { RiotMatch, RiotMatchParticipant } from '../../types.js';
import { championIconUrl, profileIconUrl, type StaticData } from '../ddragon.js';
import { championEmoji, emoji, itemEmoji, positionEmoji, rankEmoji, runeEmoji, spellEmoji } from '../emojis.js';
import { formatRank, queueName, queueTypeLabel, type LeagueEntry, type Mastery } from '../riotTracker.js';
import { cs, formatDuration, formatNumber, itemsOf, keystoneOf, killParticipation, isRemake, playerName, secondaryTreeOf, teamPlayers } from './matches.js';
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
export function matchStatsButton(matchId: string, slot: number): ActionRowBuilder<ButtonBuilder> {
	return new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder().setCustomId(`lol:mh:${matchId}:${slot}:overview`).setLabel('See match stats').setStyle(ButtonStyle.Secondary).setEmoji('📊')
	);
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
};

export type PanelGroup = { name: string; members: PanelMember[] };

function panelLine(data: StaticData, m: PanelMember): string {
	// A plain name always renders; a mention shows "unknown-user" for members the viewer's client hasn't loaded.
	const who = m.displayName ? `**${m.displayName.replace(/[*_`~|]/g, '')}** (${m.riotId})` : `**${m.riotId}**`;
	if (m.inGame) {
		const mins = Math.max(0, Math.round((Date.now() - m.inGame.startedAt) / 60000));
		return `${who} : 🔴 **${queueName(m.inGame.queueId)}** as ${championEmoji(data, m.inGame.championId)} (${mins} min)`;
	}
	const main = m.solo ?? m.flex;
	const queue = m.solo ? 'Solo/Duo' : m.flex ? 'Flex' : null;
	let line = `${who} : ${main ? rankWithEmoji(main) : `${rankEmoji(null)} Unranked`}`;
	const change = m.lastChange;
	if (change && change.delta !== null && Date.now() - Date.parse(change.at) < 24 * 3600 * 1000) {
		const arrow = change.delta >= 0 ? `▲ +${change.delta}` : `▼ ${change.delta}`;
		line += ` (${arrow} / ${queueTypeLabel(change.queueType)})`;
	} else if (queue === 'Flex') {
		line += ' (Flex)';
	}
	return line;
}

function avgRank(members: PanelMember[]): string | null {
	const scores = members.map((m) => m.solo ?? m.flex).filter((e): e is StoredEntry => Boolean(e?.tier));
	if (!scores.length) return null;
	const tiers = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
	const divs = ['IV', 'III', 'II', 'I'];
	const toScore = (e: StoredEntry) => (tiers.indexOf(e.tier) >= 7 ? 28 : tiers.indexOf(e.tier) * 4 + divs.indexOf(e.rank));
	const avg = Math.round(scores.reduce((s, e) => s + toScore(e), 0) / scores.length);
	if (avg >= 28) return 'Master+';
	const tier = tiers[Math.floor(avg / 4)];
	return `${tier.charAt(0)}${tier.slice(1).toLowerCase()} ${4 - (avg % 4)}`;
}

/** Splits the panel into embeds of at most ~3900 characters each. */
export function buildInfoPanelEmbeds(data: StaticData, groups: PanelGroup[], meta: { refreshedEveryMin: number; inGameCount: number }): EmbedBuilder[] {
	const blocks: string[] = [];
	for (const g of groups) {
		if (!g.members.length) continue;
		const avg = avgRank(g.members);
		const header = `### ${g.name}${avg ? ` (Avg rank: ${avg})` : ''}`;
		blocks.push([header, ...g.members.map((m) => panelLine(data, m))].join('\n'));
	}

	const pages: string[] = [];
	let current = '';
	for (const block of blocks) {
		for (const line of block.split('\n')) {
			if (current.length + line.length + 1 > 3900) {
				pages.push(current);
				current = '';
			}
			current += (current ? '\n' : '') + line;
		}
		current += '\n';
	}
	if (current.trim()) pages.push(current);
	if (!pages.length) pages.push('*No linked accounts yet.*');

	return pages.map((text, i) => {
		const embed = new EmbedBuilder().setColor(COLOR_NEUTRAL).setDescription(text);
		if (i === 0) embed.setTitle(`${emoji('lg_fill', '📋')} Information Panel`);
		if (i === pages.length - 1) {
			embed.setFooter({ text: `${meta.inGameCount} in game · Refreshed about every ${meta.refreshedEveryMin} minutes · Last update` }).setTimestamp(new Date());
		}
		return embed;
	});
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
