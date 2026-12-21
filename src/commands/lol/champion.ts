import { SlashCommandBuilder } from 'discord.js';
import { getStaticData } from '../../lib/ddragon.js';
import { makeEmbed } from '../../lib/embeds.js';
import { buildChampionRankingEmbed } from '../../lib/lol/embeds.js';
import { championRanking, searchChampions } from '../../lib/lol/mastery.js';
import type { BotCommand } from '../../types.js';

const championCommand: BotCommand = {
	data: new SlashCommandBuilder()
		.setName('champion')
		.setDescription('Who on this server has the most mastery on a champion?')
		.addStringOption((o) => o.setName('name').setDescription('Champion, e.g. Yasuo').setRequired(true).setAutocomplete(true)),

	async autocomplete(interaction) {
		const data = await getStaticData();
		const found = searchChampions(data, interaction.options.getFocused());
		await interaction.respond(found.slice(0, 25).map((c) => ({ name: c.name, value: c.name })));
	},

	async execute(interaction) {
		await interaction.deferReply();
		const input = interaction.options.getString('name', true);
		const data = await getStaticData();
		const [champion] = /[a-z0-9]/i.test(input) ? searchChampions(data, input) : [];
		if (!champion) {
			await interaction.editReply({ embeds: [makeEmbed('warning', 'Champion', `There is no champion called \`${input.slice(0, 50)}\`. Pick one from the list.`)] });
			return;
		}
		const ranking = await championRanking(champion.key);
		await interaction.editReply({ embeds: [buildChampionRankingEmbed({ data, champion, callerId: interaction.user.id, ...ranking })], allowedMentions: { parse: [] } });
	},
};

export default championCommand;
