import type { OverrideListEntry } from "@shared/ipc/channels"
import { type OverrideMatch, matchHeadline, readOverrideKey } from "./overrides.key"

export interface OverrideGroup {
	id: string
	label: string
	entries: OverrideListEntry[]
}

/**
 * Where a kind of correction sits in the list. Music first, one group per
 * artist, because a library corrected album by album is where the list gets
 * long; the rest are few enough to share a group each.
 */
const OTHER_GROUPS: Record<
	Exclude<OverrideMatch["kind"], "audio">,
	{ order: number; label: string }
> = {
	file: { order: 1, label: "Music without tags" },
	tv: { order: 2, label: "Series" },
	movie: { order: 3, label: "Movies" },
	video: { order: 4, label: "Videos" },
	unreadable: { order: 5, label: "Other" },
}

/** Case and width folded, so a search typed in another case or in full width still matches. */
function fold(text: string): string {
	return text.normalize("NFKC").toLocaleLowerCase()
}

/** Everything a user might type to find a correction: what it matches, what it sets, where it came from. */
function searchableText(entry: OverrideListEntry, match: OverrideMatch): string {
	const { override } = entry
	const typed =
		override.kind === "video"
			? [override.title]
			: override.kind === "untagged-audio"
				? [override.title, override.artist]
				: []
	return fold([entry.key, matchHeadline(match), override.sourceFilename, ...typed].join(" "))
}

/**
 * The artist an audio correction is listed under: the shortest saved credit its
 * own grows out of by whole words. A file with several artist tags reaches VLC
 * as one joined credit ("オカメp mai 夏色花梨"), so this is what puts every
 * line-up under "オカメp" once a correction of that artist alone exists.
 */
function leadArtist(artist: string, artists: readonly string[]): string {
	// The guests a tag names itself never lead, same as `leadCredit` in main,
	// so corrections saved before that rule still group under the artist.
	let lead = artist.replace(/ (?:feat|ft|featuring) .*$/, "")
	for (const other of artists) {
		if (other.length < lead.length && artist.startsWith(`${other} `)) lead = other
	}
	return lead
}

/** The saved corrections filtered by the search and grouped for the list. */
export function groupOverrides(entries: OverrideListEntry[], query: string): OverrideGroup[] {
	const words = fold(query).split(/\s+/).filter(Boolean)
	const artists = entries.flatMap((entry) => {
		const match = readOverrideKey(entry.key)
		return match.kind === "audio" ? [match.artist] : []
	})
	const groups = new Map<string, OverrideGroup & { order: number; sortKey: string }>()

	for (const entry of entries) {
		const match = readOverrideKey(entry.key)
		if (words.length > 0) {
			const text = searchableText(entry, match)
			if (!words.every((word) => text.includes(word))) continue
		}

		const lead = match.kind === "audio" ? leadArtist(match.artist, artists) : ""
		const id = match.kind === "audio" ? `audio:${lead}` : match.kind
		let group = groups.get(id)
		if (!group) {
			group =
				match.kind === "audio"
					? { id, label: lead, entries: [], order: 0, sortKey: lead }
					: { id, ...OTHER_GROUPS[match.kind], entries: [], sortKey: "" }
			groups.set(id, group)
		}
		group.entries.push(entry)
	}

	return [...groups.values()]
		.sort((a, b) => a.order - b.order || a.sortKey.localeCompare(b.sortKey))
		.map(({ id, label, entries: grouped }) => ({
			id,
			label,
			// Within an artist the records read in order; elsewhere the newest comes first.
			entries: grouped.sort((a, b) => {
				const ma = readOverrideKey(a.key)
				const mb = readOverrideKey(b.key)
				return ma.kind === "audio" && mb.kind === "audio"
					? ma.record.localeCompare(mb.record)
					: b.override.savedAt - a.override.savedAt
			}),
		}))
}
