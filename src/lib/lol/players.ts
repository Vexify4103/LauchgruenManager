/**
 * Resolves "which Riot account does this command mean?" for public commands:
 * a Riot ID option wins, then a member option, then the caller. Members are
 * looked up in verified_riot_accounts, which the website fills when someone
 * links their Riot account.
 */
import { getVerifiedAccountByDiscordId } from '../verifiedAccounts.js';
import { parseRiotId } from '../riot.js';
import { getAccountByRiotId } from '../riotTracker.js';
import { isOptedOut } from './optout.js';
import { trackerPuuid } from './puuidMap.js';

export type ResolvedPlayer = { puuid: string; riotId: string; discordId: string | null };

export class PlayerNotFoundError extends Error {}

export const LINK_HINT = 'Link your Riot account on https://lauchgruen.de (sign in with Discord, then verify your Riot ID).';

export async function resolvePlayer(opts: { riotId: string | null; discordId: string | null; callerId: string }): Promise<ResolvedPlayer> {
	if (opts.riotId) {
		const { gameName, tagLine } = parseRiotId(opts.riotId);
		const account = await getAccountByRiotId(gameName, tagLine);
		if (!account) throw new PlayerNotFoundError(`Riot ID \`${opts.riotId}\` does not exist.`);
		return { puuid: account.puuid, riotId: `${account.gameName}#${account.tagLine}`, discordId: null };
	}
	const discordId = opts.discordId ?? opts.callerId;
	if (discordId !== opts.callerId && (await isOptedOut(discordId))) {
		throw new PlayerNotFoundError(`<@${discordId}> has turned off LoL tracking.`);
	}
	const verified = await getVerifiedAccountByDiscordId(discordId);
	if (!verified) {
		throw new PlayerNotFoundError(discordId === opts.callerId ? `You have no linked Riot account. ${LINK_HINT}` : `<@${discordId}> has no linked Riot account.`);
	}
	const puuid = await trackerPuuid(verified, 'high');
	if (!puuid) {
		throw new PlayerNotFoundError(`The linked Riot ID \`${verified.riotId}\` no longer exists (renamed?). Re-verify on https://lauchgruen.de/me.`);
	}
	return { puuid, riotId: verified.riotId, discordId };
}
