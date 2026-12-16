import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { makeEmbed } from '../../lib/embeds.js';
import { isOptedOut, setOptedOut } from '../../lib/lol/optout.js';
import { LINK_HINT } from '../../lib/lol/players.js';
import { applyOptOut } from '../../lib/lol/tracker.js';
import { getVerifiedAccountByDiscordId } from '../../lib/verifiedAccounts.js';
import type { BotCommand } from '../../types.js';

const trackingCommand: BotCommand = {
	data: new SlashCommandBuilder()
		.setName('tracking')
		.setDescription('Turn LoL tracking of your linked Riot account on or off (LP feed, infopanel, rank role).')
		.addSubcommand((s) => s.setName('off').setDescription('Stop tracking me and delete my stored LP history.'))
		.addSubcommand((s) => s.setName('on').setDescription('Track me again.'))
		.addSubcommand((s) => s.setName('status').setDescription('Shows whether you are tracked.')),

	async execute(interaction) {
		const sub = interaction.options.getSubcommand();
		const userId = interaction.user.id;
		await interaction.deferReply({ flags: MessageFlags.Ephemeral });

		if (sub === 'off') {
			await setOptedOut(userId, true);
			// Saved; if the instant cleanup fails, the next tracker cycle does it.
			await applyOptOut(interaction.client, userId).catch((error) => console.warn('[tracking] applyOptOut:', error));
			await interaction.editReply({
				embeds: [
					makeEmbed(
						'success',
						'LoL tracking off',
						'You are no longer in the LP feed or on the infopanel, your rank role is removed and your stored LP history is deleted.\nOthers can no longer open your profile by @mention. Turn it back on any time with `/tracking on` or on the website.'
					),
				],
			});
			return;
		}

		if (sub === 'on') {
			await setOptedOut(userId, false);
			const linked = await getVerifiedAccountByDiscordId(userId);
			await interaction.editReply({
				embeds: [
					makeEmbed(
						'success',
						'LoL tracking on',
						linked
							? `**${linked.riotId}** is tracked again from the next tracker cycle (a few minutes). LP posts start with your next ranked game.`
							: `Tracking is on, but you have no linked Riot account yet. ${LINK_HINT}`
					),
				],
			});
			return;
		}

		const [optedOut, linked] = await Promise.all([isOptedOut(userId), getVerifiedAccountByDiscordId(userId)]);
		const description = !linked
			? `You have no linked Riot account, so nothing is tracked. ${LINK_HINT}`
			: optedOut
				? `**${linked.riotId}** is **not tracked**. Use \`/tracking on\` to turn it back on.`
				: `**${linked.riotId}** is **tracked**: LP feed, infopanel and rank role. Use \`/tracking off\` to stop.`;
		await interaction.editReply({ embeds: [makeEmbed('info', 'LoL tracking', description)] });
	},
};

export default trackingCommand;
