/**
 * LoL tracking opt-out, shared with the website.
 *
 *   lol_tracking_optouts  one doc per Discord user id: { _id: discordId, optedOutAt, source }
 *
 * Written by `/tracking off|on` here and by the toggle on the website's account
 * page. An opted-out member is skipped by the tracker (no LP feed, not on the
 * infopanel, no rank role), their stored LP history is deleted, and other
 * members can no longer look them up by @mention in /profile or /matchhistory.
 */
import { getDb } from '../mongo.js';

const COLLECTION = 'lol_tracking_optouts';

type OptOutDoc = { _id: string; optedOutAt: string; source: 'discord' | 'website' };

const optouts = async () => (await getDb()).collection<OptOutDoc>(COLLECTION);

export async function isOptedOut(discordId: string): Promise<boolean> {
	return Boolean(await (await optouts()).findOne({ _id: discordId }, { projection: { _id: 1 } }));
}

export async function listOptedOutIds(): Promise<Set<string>> {
	const docs = await (await optouts()).find({}, { projection: { _id: 1 } }).toArray();
	return new Set(docs.map((d) => d._id));
}

export async function setOptedOut(discordId: string, optedOut: boolean): Promise<void> {
	const col = await optouts();
	if (optedOut) {
		await col.updateOne({ _id: discordId }, { $setOnInsert: { optedOutAt: new Date().toISOString(), source: 'discord' } }, { upsert: true });
	} else {
		await col.deleteOne({ _id: discordId });
	}
}

/** Deletes everything the tracker stored about these members. */
export async function purgeTrackingData(discordIds: string[]): Promise<void> {
	if (!discordIds.length) return;
	const db = await getDb();
	await Promise.all([
		db.collection('lol_tracked_players').deleteMany({ discordId: { $in: discordIds } }),
		db.collection('lol_lp_history').deleteMany({ discordId: { $in: discordIds } }),
		db.collection('lol_masteries').deleteMany({ discordId: { $in: discordIds } }),
	]);
}
