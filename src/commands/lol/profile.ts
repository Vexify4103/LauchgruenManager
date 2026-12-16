import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { getStaticData } from '../../lib/ddragon.js';
import { makeEmbed } from '../../lib/embeds.js';
import { buildProfileEmbed } from '../../lib/lol/embeds.js';
import { getMatchCached, participantOf } from '../../lib/lol/matches.js';
import { PlayerNotFoundError, resolvePlayer } from '../../lib/lol/players.js';
import { getActiveGame, getLeagueEntries, getMatchIds, getSummoner, getTopMasteries } from '../../lib/riotTracker.js';
import type { BotCommand } from '../../types.js';

const RECENT_GAMES = 5;

const profileCommand: BotCommand = {
	data: new SlashCommandBuilder()
		.setName('profile')
		.setDescription('League profile: ranks, top champions and recent games.')
		.addUserOption((o) => o.setName('member').setDescription('Member with a linked Riot account (default: you)'))
		.addStringOption((o) => o.setName('riotid').setDescription('Any Riot ID, e.g. Name#EUW')),

	async execute(interaction) {
		await interaction.deferReply();
		try {
			const target = await resolvePlayer({
				riotId: interaction.options.getString('riotid'),
				discordId: interaction.options.getUser('member')?.id ?? null,
				callerId: interaction.user.id,
			});
			const data = await getStaticData();
			const [summoner, entries, masteries, matchIds, active] = await Promise.all([
				getSummoner(target.puuid),
				getLeagueEntries(target.puuid, 'high'),
				getTopMasteries(target.puuid, 5),
				getMatchIds(target.puuid, { count: RECENT_GAMES }, 'high'),
				getActiveGame(target.puuid, 'high'),
			]);
			const matches = await Promise.all(matchIds.map((id) => getMatchCached(id, 'high')));
			const recent = matches.flatMap((match) => {
				const p = participantOf(match, target.puuid);
				return p ? [{ match, p }] : [];
			});
			const me = active?.participants.find((p) => p.puuid === target.puuid);

			const embed = buildProfileEmbed({
				data,
				riotId: target.riotId,
				discordId: target.discordId,
				level: summoner?.summonerLevel ?? 0,
				profileIconId: summoner?.profileIconId ?? 29,
				entries,
				masteries,
				recent,
				inGame: active && me ? { queueId: active.gameQueueConfigId, championId: me.championId, startedAt: active.gameStartTime || Date.now() } : null,
			});
			await interaction.editReply({ embeds: [embed] });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			await interaction.editReply({ embeds: [makeEmbed(error instanceof PlayerNotFoundError ? 'warning' : 'error', 'Profile', message)] });
			if (!(error instanceof PlayerNotFoundError)) console.error('[profile]', error);
		}
	},
};

export default profileCommand;
