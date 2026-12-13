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
 * The saved corrections filtered by the search and grouped for the list. An
 * audio key already files a collaboration under its first credited artist, so
 * grouping on the key's artist puts "x and y" under x without parsing credits.
 */
export function groupOverrides(entries: OverrideListEntry[], query: string): OverrideGroup[] {
	const words = fold(query).split(/\s+/).filter(Boolean)
	const groups = new Map<string, OverrideGroup & { order: number; sortKey: string }>()

	for (const entry of entries) {
		const match = readOverrideKey(entry.key)
		if (words.length > 0) {
			const text = searchableText(entry, match)
			if (!words.every((word) => text.includes(word))) continue
		}

		const id = match.kind === "audio" ? `audio:${match.artist}` : match.kind
		let group = groups.get(id)
		if (!group) {
			group =
				match.kind === "audio"
					? { id, label: match.artist, entries: [], order: 0, sortKey: match.artist }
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
