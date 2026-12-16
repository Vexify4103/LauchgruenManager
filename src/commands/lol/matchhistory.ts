import { SlashCommandBuilder } from 'discord.js';
import { getStaticData } from '../../lib/ddragon.js';
import { makeEmbed } from '../../lib/embeds.js';
import { buildScoreboardEmbeds, scoreboardButtons } from '../../lib/lol/embeds.js';
import { getMatchCached } from '../../lib/lol/matches.js';
import { PlayerNotFoundError, resolvePlayer } from '../../lib/lol/players.js';
import { normalizeMatchId } from '../../lib/riot.js';
import { getMatchIds } from '../../lib/riotTracker.js';
import type { BotCommand } from '../../types.js';

const QUEUE_FILTER: Record<string, { queue?: number; type?: 'ranked' }> = {
	all: {},
	ranked: { type: 'ranked' },
	solo: { queue: 420 },
	flex: { queue: 440 },
	aram: { queue: 450 },
};

function slotOf(participants: { puuid: string }[], puuid: string | null): number | null {
	const i = puuid ? participants.findIndex((p) => p.puuid === puuid) : -1;
	return i >= 0 ? i : null;
}

const matchHistoryCommand: BotCommand = {
	data: new SlashCommandBuilder()
		.setName('matchhistory')
		.setDescription('Full scoreboard of a recent game: champions, spells, runes, KDA, items, damage.')
		.addUserOption((o) => o.setName('member').setDescription('Member with a linked Riot account (default: you)'))
		.addStringOption((o) => o.setName('riotid').setDescription('Any Riot ID, e.g. Name#EUW'))
		.addIntegerOption((o) => o.setName('game').setDescription('1 = last game, 2 = the one before, ... (default 1)').setMinValue(1).setMaxValue(20))
		.addStringOption((o) =>
			o
				.setName('queue')
				.setDescription('Only count games of this queue')
				.addChoices(
					{ name: 'All', value: 'all' },
					{ name: 'Ranked (Solo + Flex)', value: 'ranked' },
					{ name: 'Solo/Duo', value: 'solo' },
					{ name: 'Flex', value: 'flex' },
					{ name: 'ARAM', value: 'aram' }
				)
		)
		.addStringOption((o) => o.setName('matchid').setDescription('Exact match id, e.g. EUW1_1234567890 (overrides the rest)')),

	async execute(interaction) {
		await interaction.deferReply();
		try {
			const data = await getStaticData();
			const explicitId = interaction.options.getString('matchid');
			let matchId: string;
			let highlight: string | null = null;

			if (explicitId) {
				matchId = normalizeMatchId(explicitId);
				const caller = await resolvePlayer({ riotId: null, discordId: null, callerId: interaction.user.id }).catch(() => null);
				highlight = caller?.puuid ?? null;
			} else {
				const target = await resolvePlayer({
					riotId: interaction.options.getString('riotid'),
					discordId: interaction.options.getUser('member')?.id ?? null,
					callerId: interaction.user.id,
				});
				const index = (interaction.options.getInteger('game') ?? 1) - 1;
				const filter = QUEUE_FILTER[interaction.options.getString('queue') ?? 'all'];
				const ids = await getMatchIds(target.puuid, { ...filter, count: index + 1 }, 'high');
				if (!ids[index]) {
					await interaction.editReply({ embeds: [makeEmbed('warning', 'Match history', `No game #${index + 1} found for **${target.riotId}**.`)] });
					return;
				}
				matchId = ids[index];
				highlight = target.puuid;
			}

			const match = await getMatchCached(matchId, 'high');
			await interaction.editReply({
				embeds: buildScoreboardEmbeds(data, match, 'overview', highlight),
				components: [scoreboardButtons(matchId, slotOf(match.info.participants, highlight), 'overview')],
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			await interaction.editReply({ embeds: [makeEmbed(error instanceof PlayerNotFoundError ? 'warning' : 'error', 'Match history', message)] });
			if (!(error instanceof PlayerNotFoundError)) console.error('[matchhistory]', error);
		}
	},
};

export default matchHistoryCommand;
