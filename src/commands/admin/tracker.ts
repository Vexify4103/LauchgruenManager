import { ChannelType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { config } from '../../config.js';
import { makeEmbed } from '../../lib/embeds.js';
import { loadApplicationEmojis } from '../../lib/emojis.js';
import { getTrackedPlayers, getTrackerSettings, updateTrackerSettings } from '../../lib/lol/store.js';
import { ensureRankRoles, getTrackerStatus, isTrackerRunning, refreshInfoPanel, runTrackerCycle, syncRankRoles } from '../../lib/lol/tracker.js';
import { listVerifiedAccounts } from '../../lib/verifiedAccounts.js';
import { buildRecapEmbed, previousPeriod, refreshLeaderboards, refreshRecapPreview, startOfMonth, startOfWeek } from '../../lib/lol/rankings.js';
import type { BotCommand } from '../../types.js';

const TEXT_CHANNELS = [ChannelType.GuildText, ChannelType.GuildAnnouncement] as const;

const trackerCommand: BotCommand = {
	data: new SlashCommandBuilder()
		.setName('tracker')
		.setDescription('LoL tracking: LP feed, infopanel and rank roles for website-linked accounts.')
		.setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild | PermissionFlagsBits.Administrator)
		.addSubcommand((s) =>
			s
				.setName('feed')
				.setDescription('Channel for the post-game LP messages (leave empty to turn off).')
				.addChannelOption((o) =>
					o
						.setName('channel')
						.setDescription('Text channel')
						.addChannelTypes(...TEXT_CHANNELS)
				)
				.addStringOption((o) =>
					o
						.setName('mode')
						.setDescription('Which games get a post (default: highlights)')
						.addChoices(
							{ name: 'Highlights: rank ups/downs, streaks of 3+, pentas, 15+ kills, perfect games', value: 'highlights' },
							{ name: 'All ranked games', value: 'all' }
						)
				)
		)
		.addSubcommand((s) =>
			s
				.setName('infopanel')
				.setDescription('Channel for the live ranked infopanel (leave empty to turn off).')
				.addChannelOption((o) =>
					o
						.setName('channel')
						.setDescription('Text channel')
						.addChannelTypes(...TEXT_CHANNELS)
				)
		)
		.addSubcommand((s) =>
			s
				.setName('rankroles')
				.setDescription('Give every linked member a role for their highest rank (Iron … Challenger).')
				.addBooleanOption((o) => o.setName('enabled').setDescription('On or off').setRequired(true))
		)
		.addSubcommand((s) =>
			s
				.setName('leaderboard')
				.setDescription('Channel for the 8 leaderboards, refreshed at every full hour (leave empty to turn off).')
				.addChannelOption((o) =>
					o
						.setName('channel')
						.setDescription('Text channel')
						.addChannelTypes(...TEXT_CHANNELS)
				)
		)
		.addSubcommand((s) =>
			s
				.setName('recap')
				.setDescription('Channel for the weekly (Monday) and monthly (1st) ranked recap (leave empty to turn off).')
				.addChannelOption((o) =>
					o
						.setName('channel')
						.setDescription('Text channel')
						.addChannelTypes(...TEXT_CHANNELS)
				)
				.addStringOption((o) =>
					o
						.setName('preview')
						.setDescription('Only show the recap of the running week or month to you, change nothing')
						.addChoices({ name: 'This week so far', value: 'week' }, { name: 'This month so far', value: 'month' })
				)
		)
		.addSubcommand((s) => s.setName('status').setDescription('Shows tracker settings and the last cycle.'))
		.addSubcommand((s) => s.setName('run').setDescription('Runs one tracker cycle now.'))
		.addSubcommand((s) => s.setName('reloademojis').setDescription('Reloads the application emojis (after pnpm emojis:upload).')),

	async execute(interaction) {
		const sub = interaction.options.getSubcommand();
		const client = interaction.client;

		if (sub === 'feed' || sub === 'infopanel') {
			const channel = interaction.options.getChannel('channel');
			await interaction.deferReply({ flags: MessageFlags.Ephemeral });
			if (sub === 'feed') {
				const mode = interaction.options.getString('mode');
				// Only change the mode when it was given, so turning the feed off keeps it.
				await updateTrackerSettings({ feedChannelId: channel?.id ?? null, ...(mode ? { feedMode: mode === 'all' ? 'all' : 'highlights' } : {}) });
			} else {
				const old = await getTrackerSettings();
				if (old.infoChannelId && old.infoMessageIds.length) {
					const oldChannel = await client.channels.fetch(old.infoChannelId).catch(() => null);
					if (oldChannel?.isTextBased() && !oldChannel.isDMBased()) {
						for (const id of old.infoMessageIds) await oldChannel.messages.delete(id).catch(() => null);
					}
				}
				await updateTrackerSettings({ infoChannelId: channel?.id ?? null, infoMessageIds: [] });
				if (channel) await refreshInfoPanel(client).catch((e) => console.warn('[tracker] infopanel:', e));
			}
			const label = sub === 'feed' ? 'LP feed' : 'Infopanel';
			await interaction.editReply({
				embeds: [
					makeEmbed(
						'success',
						label,
						channel
							? `${label} posts in ${channel}. ${sub === 'feed' ? 'The first cycle only records current ranks; posts start with the next ranked game.' : 'It updates every 10 minutes (:00, :10, :20 …).'}`
							: `${label} turned off.`
					),
				],
			});
			return;
		}

		if (sub === 'leaderboard') {
			const channel = interaction.options.getChannel('channel');
			await interaction.deferReply({ flags: MessageFlags.Ephemeral });
			const old = await getTrackerSettings();
			if (old.leaderboardChannelId && old.leaderboardMessageIds.length) {
				const oldChannel = await client.channels.fetch(old.leaderboardChannelId).catch(() => null);
				if (oldChannel?.isTextBased() && !oldChannel.isDMBased()) {
					for (const id of old.leaderboardMessageIds) await oldChannel.messages.delete(id).catch(() => null);
				}
			}
			await updateTrackerSettings({ leaderboardChannelId: channel?.id ?? null, leaderboardMessageIds: [] });
			if (channel) {
				try {
					await refreshLeaderboards(client);
				} catch (error) {
					await interaction.editReply({
						embeds: [
							makeEmbed(
								'error',
								'Leaderboards',
								`Saved, but posting in ${channel} failed: ${error instanceof Error ? error.message : error}
Check the bot's permissions there; it retries at the next full hour.`
							),
						],
					});
					return;
				}
			}
			await interaction.editReply({
				embeds: [makeEmbed('success', 'Leaderboards', channel ? `Leaderboards posted in ${channel}, refreshed at every full hour.` : 'Leaderboards turned off.')],
			});
			return;
		}

		if (sub === 'recap') {
			const preview = interaction.options.getString('preview');
			await interaction.deferReply({ flags: MessageFlags.Ephemeral });
			if (preview === 'week' || preview === 'month') {
				const now = new Date();
				const start = preview === 'week' ? startOfWeek(now) : startOfMonth(now);
				const note = interaction.options.getChannel('channel') ? 'Preview only: the channel was not changed. Run the command again without preview to set it.' : undefined;
				await interaction.editReply({ content: note, embeds: [await buildRecapEmbed(preview, start, now, true)] });
				return;
			}
			const channel = interaction.options.getChannel('channel');
			const old = await getTrackerSettings();
			if (old.recapChannelId && old.recapPreviewMessageId) {
				const oldChannel = await client.channels.fetch(old.recapChannelId).catch(() => null);
				if (oldChannel?.isTextBased() && !oldChannel.isDMBased()) await oldChannel.messages.delete(old.recapPreviewMessageId).catch(() => null);
			}
			// Start with the next recap; the periods before tracking started have no data.
			await updateTrackerSettings({
				recapPreviewMessageId: null,
				recapChannelId: channel?.id ?? null,
				lastWeeklyRecapEnd: previousPeriod('week').end.toISOString(),
				lastMonthlyRecapEnd: previousPeriod('month').end.toISOString(),
			});
			if (channel) await refreshRecapPreview(client).catch((e) => console.warn('[recap] preview:', e));
			await interaction.editReply({
				embeds: [
					makeEmbed(
						'success',
						'Ranked recap',
						channel
							? `Recaps post in ${channel}: weekly on Monday 00:05, monthly on the 1st at 00:10 (Berlin time). Use \`/tracker recap preview:This week so far\` to see one now.`
							: 'Recaps turned off.'
					),
				],
			});
			return;
		}

		if (sub === 'rankroles') {
			const enabled = interaction.options.getBoolean('enabled', true);
			await interaction.deferReply({ flags: MessageFlags.Ephemeral });
			await updateTrackerSettings({ rankRolesEnabled: enabled });
			if (enabled) {
				const ids = await ensureRankRoles(interaction.guild);
				const result = await syncRankRoles(client);
				await interaction.editReply({
					embeds: [
						makeEmbed(
							'success',
							'Rank roles on',
							`Roles: ${Object.values(ids)
								.map((id) => `<@&${id}>`)
								.join(' ')}\nAssigned ${result.added}, removed ${result.removed}.\nThe bot role must sit above these roles in Server Settings → Roles.`
						),
					],
				});
			} else {
				await interaction.editReply({
					embeds: [makeEmbed('success', 'Rank roles off', 'Existing rank roles stay on members; delete the roles if you no longer want them.')],
				});
			}
			return;
		}

		if (sub === 'run') {
			await interaction.deferReply({ flags: MessageFlags.Ephemeral });
			if (isTrackerRunning()) {
				await interaction.editReply({ embeds: [makeEmbed('info', 'Tracker', 'A cycle is already running. Check `/tracker status` in a few minutes.')] });
				return;
			}
			await runTrackerCycle(client);
			await refreshInfoPanel(client).catch((e) => console.warn('[tracker] infopanel:', e));
			const s = getTrackerStatus().lastCycle;
			await interaction.editReply({
				embeds: [
					makeEmbed(
						'success',
						'Tracker cycle done',
						s
							? `${s.checked} accounts checked, ${s.unresolved} Riot IDs not found, ${s.posted} LP posts, ${s.errors} errors, ${Math.round(s.durationMs / 1000)}s.`
							: 'Nothing to do (no channel and no rank roles set).'
					),
				],
			});
			return;
		}

		if (sub === 'reloademojis') {
			await interaction.deferReply({ flags: MessageFlags.Ephemeral });
			const count = await loadApplicationEmojis(client);
			const settings = await getTrackerSettings();
			if (settings.infoChannelId) await refreshInfoPanel(client).catch(() => null);
			await interaction.editReply({ embeds: [makeEmbed('success', 'Emojis reloaded', `${count} application emojis loaded.`)] });
			return;
		}

		// status
		const [settings, tracked, linked] = await Promise.all([getTrackerSettings(), getTrackedPlayers(), listVerifiedAccounts()]);
		const status = getTrackerStatus();
		const last = status.lastCycle;
		await interaction.reply({
			embeds: [
				makeEmbed('info', 'LoL tracker').addFields(
					{ name: 'LP feed', value: settings.feedChannelId ? `<#${settings.feedChannelId}> (${settings.feedMode})` : 'off', inline: true },
					{ name: 'Infopanel', value: settings.infoChannelId ? `<#${settings.infoChannelId}>` : 'off', inline: true },
					{ name: 'Rank roles', value: settings.rankRolesEnabled ? 'on' : 'off', inline: true },
					{ name: 'Leaderboards', value: settings.leaderboardChannelId ? `<#${settings.leaderboardChannelId}>` : 'off', inline: true },
					{ name: 'Recaps', value: settings.recapChannelId ? `<#${settings.recapChannelId}>` : 'off', inline: true },
					{
						name: 'Accounts',
						value: `${linked.length} linked on the website · ${tracked.length} tracked · ${tracked.filter((p) => p.inGame).length} in game`,
						inline: false,
					},
					{
						name: 'Last cycle',
						value: last
							? `<t:${Math.round(last.startedAt / 1000)}:R> · ${last.checked} checked · ${last.unresolved} not found · ${last.posted} posts · ${last.errors} errors · ${Math.round(last.durationMs / 1000)}s${status.running ? ' · running now' : ''}`
							: status.running
								? 'running now'
								: 'none yet',
					},
					{ name: 'Interval', value: `${config.trackerIntervalSec}s (cycles take longer when the Riot rate limit is the bottleneck)` }
				),
			],
			flags: MessageFlags.Ephemeral,
		});
	},
};

export default trackerCommand;
