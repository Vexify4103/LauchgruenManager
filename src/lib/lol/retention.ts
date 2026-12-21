/**
 * Deletes stored tracking data of people who are gone. Someone who leaves the
 * server or unlinks their Riot account drops off the panel right away, but
 * keeps their LP history for 30 days in case they come back.
 *
 *   lol_tracking_inactive  { _id: discordId, since: Date }  not tracked since
 *
 * The clock starts the first time the tracker no longer sees the person and
 * is cleared as soon as they are tracked again.
 */
import { getDb } from '../mongo.js';
import { purgeTrackingData } from './optout.js';

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

type InactiveDoc = { _id: string; since: Date };

/**
 * @param activeIds everyone the tracker follows right now. Only pass a list
 * that was read successfully: anyone missing from it counts as gone.
 * @returns how many people's data was deleted.
 */
export async function cleanupInactive(activeIds: string[], now = new Date()): Promise<number> {
	if (!activeIds.length) return 0;
	const db = await getDb();
	const inactive = db.collection<InactiveDoc>('lol_tracking_inactive');
	const puuidMap = db.collection<{ _id: string }>('lol_puuid_map');

	// First, so someone who came back while the bot was offline is never deleted.
	await inactive.deleteMany({ _id: { $in: activeIds } });

	const active = new Set(activeIds);
	const [historyIds, mapDocs] = await Promise.all([
		db.collection('lol_lp_history').distinct('discordId') as Promise<string[]>,
		puuidMap.find({}, { projection: { _id: 1 } }).toArray(),
	]);
	const mapIdsByMember = new Map<string, string[]>(); // ids are "<keyFingerprint>:<discordId>"
	for (const { _id } of mapDocs) {
		const discordId = _id.slice(_id.indexOf(':') + 1);
		mapIdsByMember.set(discordId, [...(mapIdsByMember.get(discordId) ?? []), _id]);
	}

	const gone = [...new Set([...historyIds, ...mapIdsByMember.keys()])].filter((id) => !active.has(id));
	if (!gone.length) return 0;
	await inactive.bulkWrite(gone.map((id) => ({ updateOne: { filter: { _id: id }, update: { $setOnInsert: { since: now } }, upsert: true } })));

	const expired = (await inactive.find({ _id: { $in: gone }, since: { $lte: new Date(now.getTime() - KEEP_MS) } }).toArray()).map((d) => d._id);
	if (!expired.length) return 0;
	await purgeTrackingData(expired);
	await puuidMap.deleteMany({ _id: { $in: expired.flatMap((id) => mapIdsByMember.get(id) ?? []) } });
	await inactive.deleteMany({ _id: { $in: expired } });
	return expired.length;
}
