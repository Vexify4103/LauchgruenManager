/**
 * Live status of Twitch channels that members linked on the website
 * (`tournament_twitch_links`, written by the Web app). Members can hide their
 * channel in Discord on /me (showInDiscord: false).
 *
 * Off while TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET are not set. Errors never
 * reach the caller: no answer from Twitch just means no live links.
 */
import { config } from '../config.js';
import { getDb } from './mongo.js';

const MAX_IDS_PER_CALL = 100;
const TIMEOUT_MS = 5_000;

type TwitchLinkDoc = { _id: string; twitchUserId: string; showInDiscord?: boolean };
type HelixStream = { user_id: string; user_login: string };

let token: { value: string; expiresAt: number } | null = null;

async function appToken(): Promise<string> {
	if (token && token.expiresAt > Date.now() + 60_000) return token.value;
	const res = await fetch('https://id.twitch.tv/oauth2/token', {
		method: 'POST',
		body: new URLSearchParams({ client_id: config.twitchClientId!, client_secret: config.twitchClientSecret!, grant_type: 'client_credentials' }),
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!res.ok) throw new Error(`token request failed: ${res.status}`);
	const json = (await res.json()) as { access_token: string; expires_in: number };
	token = { value: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
	return token.value;
}

async function liveStreams(userIds: string[], retry = true): Promise<HelixStream[]> {
	const params = new URLSearchParams({ first: String(MAX_IDS_PER_CALL) }); // the default page size is only 20
	for (const id of userIds) params.append('user_id', id);
	const res = await fetch(`https://api.twitch.tv/helix/streams?${params}`, {
		headers: { Authorization: `Bearer ${await appToken()}`, 'Client-Id': config.twitchClientId! },
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (res.status === 401 && retry) {
		token = null; // expired or revoked early
		return liveStreams(userIds, false);
	}
	if (!res.ok) throw new Error(`streams request failed: ${res.status}`);
	return ((await res.json()) as { data: HelixStream[] }).data;
}

/** Channel URL per Discord ID, only for members who are live right now and allow the link in Discord. */
export async function getLiveChannels(discordIds: string[]): Promise<Map<string, string>> {
	const live = new Map<string, string>();
	if (!config.twitchClientId || !config.twitchClientSecret || !discordIds.length) return live;
	try {
		const db = await getDb();
		const links = await db
			.collection<TwitchLinkDoc>('tournament_twitch_links')
			.find({ _id: { $in: discordIds }, showInDiscord: { $ne: false } })
			.toArray();
		const discordIdByTwitchId = new Map(links.filter((l) => l.twitchUserId).map((l) => [l.twitchUserId, l._id]));
		const twitchIds = [...discordIdByTwitchId.keys()];
		for (let i = 0; i < twitchIds.length; i += MAX_IDS_PER_CALL) {
			for (const stream of await liveStreams(twitchIds.slice(i, i + MAX_IDS_PER_CALL))) {
				const discordId = discordIdByTwitchId.get(stream.user_id);
				if (discordId) live.set(discordId, `https://www.twitch.tv/${stream.user_login}`);
			}
		}
	} catch (error) {
		console.warn('[twitch] live check failed:', error instanceof Error ? error.message : error);
	}
	return live;
}
