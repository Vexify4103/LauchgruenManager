/**
 * Buttons with custom id "lol:mh:<matchId>:<slot|->:<view>".
 * From an LP feed post they open the scoreboard as a private reply; inside a
 * scoreboard they switch the view in place.
 */
import { MessageFlags, type ButtonInteraction } from 'discord.js';
import { getStaticData } from '../ddragon.js';
import { makeEmbed } from '../embeds.js';
import { buildScoreboardEmbeds, scoreboardButtons, type ScoreboardView } from './embeds.js';
import { getMatchCached } from './matches.js';

const VIEWS: ScoreboardView[] = ['overview', 'builds', 'damage'];

export async function handleLolButton(interaction: ButtonInteraction): Promise<void> {
	const [, kind, matchId, slotRaw, viewRaw] = interaction.customId.split(':');
	if (kind !== 'mh' || !matchId) {
		await interaction.reply({ content: 'This button is no longer supported.', flags: MessageFlags.Ephemeral }).catch(() => null);
		return;
	}
	const view = VIEWS.includes(viewRaw as ScoreboardView) ? (viewRaw as ScoreboardView) : 'overview';
	const slot = slotRaw === '-' ? null : Number(slotRaw);

	const isScoreboard = interaction.message.components.some((row) =>
		'components' in row ? row.components.some((c) => 'customId' in c && typeof c.customId === 'string' && c.customId.endsWith(':builds')) : false
	);

	try {
		if (isScoreboard) await interaction.deferUpdate();
		else await interaction.deferReply({ flags: MessageFlags.Ephemeral });

		const [data, match] = await Promise.all([getStaticData(), getMatchCached(matchId, 'high')]);
		const highlight = slot !== null && Number.isInteger(slot) ? (match.info.participants[slot]?.puuid ?? null) : null;
		await interaction.editReply({
			embeds: buildScoreboardEmbeds(data, match, view, highlight),
			components: [scoreboardButtons(matchId, slot, view)],
		});
	} catch (error) {
		console.error('[lol button]', error);
		const embed = makeEmbed('error', 'Match stats', error instanceof Error ? error.message : String(error));
		if (interaction.deferred || interaction.replied) await interaction.followUp({ embeds: [embed], flags: MessageFlags.Ephemeral }).catch(() => null);
		else await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral }).catch(() => null);
	}
}
