import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { getStaticData } from '../../lib/ddragon.js';
import { makeEmbed } from '../../lib/embeds.js';
import { buildTeamAnalysisEmbeds, type AnalysisChamp, type AnalysisPlayer } from '../../lib/lol/embeds.js';
import { getMatchCached, participantOf } from '../../lib/lol/matches.js';
import { parseRiotId } from '../../lib/riot.js';
import { getAccountByRiotId, getLeagueEntries, getMatchIds, getTopMasteries, rankScore } from '../../lib/riotTracker.js';
import type { BotCommand } from '../../types.js';

const ROLES = [
	{ option: 'top', label: 'Top' },
	{ option: 'jungle', label: 'Jng' },
	{ option: 'mid', label: 'Mid' },
	{ option: 'adc', label: 'Adc' },
	{ option: 'support', label: 'Sup' },
] as const;

async function analysePlayer(role: string, riotId: string, games: number): Promise<AnalysisPlayer> {
	let parsed: { gameName: string; tagLine: string };
	try {
		parsed = parseRiotId(riotId);
	} catch {
		return { role, riotId, found: false, rank: null, totalGames: 0, champs: [] };
	}
	const account = await getAccountByRiotId(parsed.gameName, parsed.tagLine);
	if (!account) return { role, riotId, found: false, rank: null, totalGames: 0, champs: [] };

	const [entries, masteries, ids] = await Promise.all([
		getLeagueEntries(account.puuid, 'high'),
		getTopMasteries(account.puuid, 10),
		getMatchIds(account.puuid, { type: 'ranked', count: games }, 'high'),
	]);
	const matches = await Promise.all(ids.map((id) => getMatchCached(id, 'high')));

	const champs = new Map<number, AnalysisChamp>();
	const champ = (id: number) => {
		let c = champs.get(id);
		if (!c) champs.set(id, (c = { championId: id, games: 0, wins: 0, kills: 0, deaths: 0, assists: 0, mastery: 0 }));
		return c;
	};
	let totalGames = 0;
	for (const match of matches) {
		const p = participantOf(match, account.puuid);
		if (!p?.championId) continue;
		const c = champ(p.championId);
		c.games++;
		totalGames++;
		if (p.win) c.wins++;
		c.kills += p.kills;
		c.deaths += p.deaths;
		c.assists += p.assists;
	}
	for (const m of masteries) {
		if (champs.has(m.championId) || champs.size < 5) champ(m.championId).mastery = m.championPoints;
	}

	const rank = entries.filter((e) => e.queueType === 'RANKED_SOLO_5x5' || e.queueType === 'RANKED_FLEX_SR').sort((a, b) => rankScore(b) - rankScore(a))[0] ?? null;

	return {
		role,
		riotId: `${account.gameName}#${account.tagLine}`,
		found: true,
		rank,
		totalGames,
		champs: [...champs.values()].sort((a, b) => b.games - a.games || b.mastery - a.mastery),
	};
}

const teamAnalysisCommand: BotCommand = {
	data: (() => {
		const b = new SlashCommandBuilder().setName('teamanalysis').setDescription('Scout a team (Clash / tournament): champion pools, win rates and ban recommendations.');
		for (const r of ROLES) b.addStringOption((o) => o.setName(r.option).setDescription(`Riot ID of the ${r.option} player, e.g. Name#EUW`));
		b.addIntegerOption((o) => o.setName('games').setDescription('Ranked games to look at per player (default 10)').setMinValue(5).setMaxValue(20));
		return b;
	})(),

	async execute(interaction) {
		const picks = ROLES.map((r) => ({ label: r.label, riotId: interaction.options.getString(r.option) })).filter(
			(r): r is { label: (typeof ROLES)[number]['label']; riotId: string } => Boolean(r.riotId)
		);
		if (!picks.length) {
			await interaction.reply({
				embeds: [makeEmbed('warning', 'Team analysis', 'Give at least one Riot ID (top, jungle, mid, adc or support).')],
				flags: MessageFlags.Ephemeral,
			});
			return;
		}
		const games = interaction.options.getInteger('games') ?? 10;
		await interaction.deferReply();
		await interaction.editReply({ embeds: [makeEmbed('info', 'Team analysis', `Analysing ${picks.length} player(s), ${games} ranked games each… this can take a minute.`)] });

		try {
			const data = await getStaticData();
			const players = await Promise.all(picks.map((p) => analysePlayer(p.label, p.riotId, games)));
			await interaction.editReply({ embeds: buildTeamAnalysisEmbeds(data, players, games) });
		} catch (error) {
			console.error('[teamanalysis]', error);
			await interaction.editReply({ embeds: [makeEmbed('error', 'Team analysis', error instanceof Error ? error.message : String(error))] });
		}
	},
};

export default teamAnalysisCommand;
