import { createHash } from "node:crypto"
import { normalize } from "@main/core/similarity"
import type { AudioFileIdentity, TrackQuery } from "./music.types"

const TRACK_PREFIX = "track:"
const AUDIO_OVERRIDE_PREFIX = "audio:"
const FILE_OVERRIDE_PREFIX = "file:"
const FINGERPRINT_PREFIX = "fp:"

/**
 * Cache identity of a track query: credit, title and album, normalized.
 *
 * The album is in the key because the resolver picks the cover by that same
 * tag: the album track and the single are two different covers, and one key for
 * both would serve whichever resolved first to each. The credit is sorted so
 * the entry does not depend on the order the tag and the collaboration suffix
 * were read in.
 */
export function musicKey(query: TrackQuery): string {
	const artists = query.artists
		.map(normalize)
		.filter((artist) => artist.length > 0)
		.sort()
	return `${TRACK_PREFIX}${artists.join("|")}|${normalize(query.title)}|${normalize(query.album ?? "")}`
}

/**
 * Where an audio override is filed, deliberately not `musicKey`: a correction is
 * about a record's artwork, and keyed per track it would have to be typed once
 * per song, twenty times for a twenty track release.
 *
 * So the key is the credit plus the album, falling back to the title when there
 * is no album tag. The credit is the artist tag alone, without the suffix's
 * collaborators, which change from track to track and would split the album back
 * into one key per song. It leads the key because the store refuses one whose
 * first component is empty, which keeps a file with no artist tag from claiming
 * the cover of every other file with no artist tag.
 */
export function audioOverrideKey(query: TrackQuery): string {
	const artist = leadCredit(normalize(query.artists[0] ?? ""))
	const album = normalize(query.album ?? "")
	return `${AUDIO_OVERRIDE_PREFIX}${artist}|${album.length > 0 ? album : normalize(query.title)}`
}

/**
 * A normalized credit without the guests an artist tag names itself:
 * "okamep feat hanakuma chifuyu" files under "okamep", so every feat. on an
 * album shares one correction the way the title's suffix already did.
 */
export function leadCredit(credit: string): string {
	return credit.replace(/ (?:feat|ft|featuring) .*$/, "")
}

/**
 * Whether two normalized credits name the same line-up or one grows out of the
 * other by whole words: "オカメp", "オカメp mai" and "オカメp mai 夏色花梨" all
 * share. A file with several artist tags reaches VLC as one joined credit, so
 * every line-up on an album would otherwise need its own correction. Whole
 * words keep "the beatles" apart from "the rolling stones".
 */
export function sharesCredit(a: string, b: string): boolean {
	return a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `)
}

/**
 * The saved audio correction that applies to the record at `key`: its own, or
 * else one for the same album under a credit it shares, the longest such credit
 * first since it is the closest line-up. `null` when none applies.
 */
export function sharedAudioOverride(key: string, saved: readonly string[]): string | null {
	if (saved.includes(key)) return key
	const own = splitAudioKey(key)
	if (own === null) return null

	let best: { key: string; artist: string } | null = null
	for (const candidate of saved) {
		const other = splitAudioKey(candidate)
		if (other === null || other.record !== own.record) continue
		if (!sharesCredit(own.artist, other.artist)) continue
		if (best === null || other.artist.length > best.artist.length) {
			best = { key: candidate, artist: other.artist }
		}
	}
	return best?.key ?? null
}

function splitAudioKey(key: string): { artist: string; record: string } | null {
	if (!key.startsWith(AUDIO_OVERRIDE_PREFIX)) return null
	const separator = key.indexOf("|")
	if (separator < 0) return null
	const artist = key.slice(AUDIO_OVERRIDE_PREFIX.length, separator)
	return artist.length > 0 ? { artist, record: key.slice(separator + 1) } : null
}

/**
 * Where a correction is filed for audio whose tags name nothing, the one kind of
 * file `audioOverrideKey` cannot key: with no artist tag its first component is
 * empty, and the store refuses that so one cover cannot claim every untagged
 * file in a library.
 *
 * No size and no modification time, unlike `fingerprintKey` below: that pair
 * retires an answer derived from the bytes, and a correction is not derived from
 * anything, so a tag editor or a ReplayGain pass must not throw it away.
 *
 * Unhashed, because a correction that stops applying is only explainable if the
 * list can name the file it was filed against.
 */
export function fileOverrideKey(path: string): string {
	return `${FILE_OVERRIDE_PREFIX}${path}`
}

/**
 * Cache identity of an answer that came from the audio itself.
 *
 * Deliberately not `musicKey`: a file with no tags derives the same track key as
 * every other untagged file in the library, and one entry under it would hand
 * the first cover identified to all of them. The size and the modification time
 * are in here so re-encoding or replacing the file stops the old answer rather
 * than serving it for a day.
 *
 * Hashed because the value is a path of unbounded length that lands in a json
 * file the user can open, and nothing ever reads it back.
 */
export function fingerprintKey(file: AudioFileIdentity): string {
	const identity = `${file.path}|${file.size}|${file.modifiedAt}`
	return `${FINGERPRINT_PREFIX}${createHash("sha1").update(identity).digest("hex")}`
}

/**
 * Whether a cache key names a track the audio override at `overrideKey`
 * corrects, which is what saving or deleting that override has to evict. The two
 * shapes are read apart rather than compared: the override is one per record
 * while the cache key is one per track and puts the album last, after a credit
 * of unknown length, so the track keys can be neither computed from the override
 * key nor prefix matched against it.
 *
 * The credit is tested by membership because `musicKey` sorts it, which loses
 * which name came from the artist tag: a track where the override's artist is
 * only a guest matches too, and the same album title by two artists evicts both.
 * That direction is the safe one, since an extra eviction costs one lookup while
 * a track left behind keeps serving the cover the user corrected.
 */
export function overrideCoversTrack(cacheKey: string, overrideKey: string): boolean {
	if (!cacheKey.startsWith(TRACK_PREFIX)) return false
	const override = splitAudioKey(overrideKey)
	if (override === null) return false
	const { artist, record } = override

	// `normalize` collapses everything that is not a letter or a digit, the pipe
	// included, so no component can hold the separator these are split on.
	const parts = cacheKey.slice(TRACK_PREFIX.length).split("|")
	const album = parts.at(-1) ?? ""
	const title = parts.at(-2) ?? ""
	const artists = parts.slice(0, -2)

	// A shared credit, not only an equal one: the correction also reaches the
	// line-ups `sharedAudioOverride` hands it to.
	if (!artists.some((credit) => sharesCredit(credit, artist))) return false
	return album.length > 0 ? album === record : title === record
}
