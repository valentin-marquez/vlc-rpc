import type { OverrideListEntry } from "@shared/ipc/channels"
import { describe, expect, it } from "vitest"
import { groupOverrides } from "./overrides.group"

function audio(key: string, savedAt = 0): OverrideListEntry {
	return {
		key,
		override: {
			kind: "audio",
			cover: "https://vocadb.example/c.jpg",
			sourceFilename: `${key}.mp3`,
			savedAt,
		},
	}
}

const entries: OverrideListEntry[] = [
	audio("audio:オカメp|ネコの歌"),
	audio("audio:オカメp|アイノマテリアル"),
	audio("audio:daft punk|discovery"),
	{
		key: "tv:frieren|1",
		override: { kind: "video", title: "Frieren", sourceFilename: "frieren.mkv", savedAt: 5 },
	},
	{
		key: "file:/music/untagged.mp3",
		override: { kind: "untagged-audio", title: "Demo", sourceFilename: "untagged.mp3", savedAt: 3 },
	},
]

describe("Grouping corrections", () => {
	it("puts music first, one group per artist, then the other kinds", () => {
		const groups = groupOverrides(entries, "")

		expect(groups.map((group) => group.label)).toEqual([
			"daft punk",
			"オカメp",
			"Music without tags",
			"Series",
		])
	})

	it("lists an artist's records in order", () => {
		const okame = groupOverrides(entries, "").find((group) => group.label === "オカメp")

		expect(okame?.entries.map((entry) => entry.key)).toEqual([
			"audio:オカメp|アイノマテリアル",
			"audio:オカメp|ネコの歌",
		])
	})
})

describe("Grouping line-ups", () => {
	it("lists every line-up of an artist under the artist alone", () => {
		const groups = groupOverrides(
			[
				audio("audio:オカメp|ネコの歌"),
				audio("audio:オカメp mai|used to it"),
				audio("audio:オカメp mai 夏色花梨|used to it"),
				audio("audio:オカメ|other"),
			],
			"",
		)

		expect(groups.map((group) => [group.label, group.entries.length])).toEqual([
			["オカメ", 1],
			["オカメp", 3],
		])
	})
})

describe("Grouping guests", () => {
	it("lists corrections saved under a feat. credit under the artist", () => {
		const groups = groupOverrides(
			[audio("audio:okamep feat mai|monologue"), audio("audio:okamep feat hatsune miku|monologue")],
			"",
		)

		expect(groups.map((group) => [group.label, group.entries.length])).toEqual([["okamep", 2]])
	})
})

describe("Searching corrections", () => {
	it("finds Japanese text, in any case or width", () => {
		expect(groupOverrides(entries, "オカメＰ").flatMap((group) => group.entries)).toHaveLength(2)
		expect(groupOverrides(entries, "DAFT").flatMap((group) => group.entries)).toHaveLength(1)
	})

	it("needs every word to match, in any field", () => {
		const found = groupOverrides(entries, "オカメ ネコ").flatMap((group) => group.entries)

		expect(found.map((entry) => entry.key)).toEqual(["audio:オカメp|ネコの歌"])
	})

	it("finds a correction by the title the user typed", () => {
		const found = groupOverrides(entries, "frieren").flatMap((group) => group.entries)

		expect(found.map((entry) => entry.key)).toEqual(["tv:frieren|1"])
	})

	it("returns no groups when nothing matches", () => {
		expect(groupOverrides(entries, "nothing like this")).toEqual([])
	})
})
