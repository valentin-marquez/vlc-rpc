import { promises as fs } from "node:fs"
import { logger } from "@main/core/logger"
import type { Client as VlcClient } from "@main/features/vlc"
import type { VlcStatus } from "@shared/vlc/vlc.types"
import { coverKey } from "./cover.key"
import type { Store as CoverStore } from "./cover.store"
import type { CoverOutcome } from "./cover.types"
import type { Uploader as CoverUploader } from "./cover.uploader"

/**
 * The extension the bytes really carry. VLC extracts PNG artwork as often as
 * JPEG, and a host that checks the content against the name refuses a PNG
 * called .jpg.
 */
export function imageExtension(bytes: Buffer): string {
	if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
		return "png"
	}
	if (bytes.subarray(0, 4).toString("latin1") === "GIF8") return "gif"
	if (
		bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
		bytes.subarray(8, 12).toString("latin1") === "WEBP"
	) {
		return "webp"
	}
	return "jpg"
}

/**
 * The path Windows really created for a folder VLC named. Windows drops trailing
 * dots and spaces from a name it creates, so VLC's art folder for "ONI INC." is
 * "ONI INC" on disk, while the url VLC reports keeps the dot (#60). Opening a
 * path trims only its last component, so every folder has to be trimmed here.
 */
export function windowsArtworkPath(path: string): string {
	return path
		.split(/[\\/]/)
		.map((segment) => segment.replace(/[. ]+$/, ""))
		.join("\\")
}

/** Service to fetch album cover art for audio files */
export class Resolver {
	private lastKey: string | null = null
	private lastOutcome: CoverOutcome | null = null

	constructor(
		private readonly vlc: VlcClient,
		private readonly store: CoverStore,
		private readonly uploader: CoverUploader,
	) {
		logger.info("Cover art service initialized")
	}

	/**
	 * Fetch the cover art outcome using all available media information. Cached
	 * by coverKey: advancing to the next track on the same album returns the
	 * cached outcome instead of repeating the network round trip.
	 */
	public async fetch(mediaInfo: VlcStatus | null): Promise<CoverOutcome> {
		const media = this.extractMediaData(mediaInfo)
		if (!media || !mediaInfo) {
			return { kind: "no-artwork" }
		}

		const key = coverKey({ media })
		if (key === this.lastKey && this.lastOutcome) {
			return this.lastOutcome
		}

		const outcome = await this.resolve(media)
		// A failed publish says nothing about the album, only about this attempt,
		// so it is not remembered: the next poll retries instead of reporting a
		// cached failure until the track changes.
		if (outcome.kind === "publish-failed") {
			return outcome
		}

		this.lastKey = key
		this.lastOutcome = outcome
		return outcome
	}

	private async resolve(media: VlcStatus["media"]): Promise<CoverOutcome> {
		// Step 1: Check if media already has an uploaded image URL in its metadata
		const fileUri = await this.vlc.getCurrentFileUri()
		if (fileUri && media.artworkUrl) {
			const filePath = this.store.vlcUriToFilePath(fileUri)
			if (filePath) {
				const customMetadata = await this.store.readMetadataTags(filePath)
				if (customMetadata) {
					const parsed = this.uploader.parseMetadataTags(customMetadata)
					if (parsed.imageUrl && !parsed.isExpired) {
						logger.info(`Using existing uploaded cover image: ${parsed.imageUrl}`)
						return { kind: "published", url: parsed.imageUrl }
					}

					if (parsed.isExpired) {
						logger.info("Existing uploaded cover image has expired, will re-upload")
					}
				}
			}
		}

		// Step 2: Prioritize local artwork from the file
		if (media.artworkUrl?.startsWith("file://")) {
			return await this.publishLocalArtwork(media.artworkUrl, fileUri)
		}

		// Not the end of the search: the artwork coordinator takes a no-artwork
		// answer to the catalogs. This feature only ever looks inside the file.
		logger.info("The file carries no artwork of its own")
		return { kind: "no-artwork" }
	}

	/** Upload the artwork VLC extracted from the file so Discord can display it. */
	private async publishLocalArtwork(
		artworkUrl: string,
		fileUri: string | null,
	): Promise<CoverOutcome> {
		try {
			const localPath = artworkUrl.replace("file://", "")
			const decodedPath = decodeURIComponent(localPath)

			// Handle Windows paths
			const fixedPath =
				process.platform === "win32"
					? windowsArtworkPath(decodedPath.replace(/^\//, ""))
					: decodedPath

			const imageBuffer = await fs.readFile(fixedPath)
			const filename = `cover_${Date.now()}.${imageExtension(imageBuffer)}`
			const uploaded = await this.uploader.uploadImage(imageBuffer, filename, 24 * 7) // 7 days

			if (uploaded && fileUri) {
				// Store the uploaded URL in metadata for future use, for no longer
				// than the host that won keeps the file.
				const filePath = this.store.vlcUriToFilePath(fileUri)
				if (filePath) {
					const expiryDate = new Date(Date.now() + uploaded.expiryHours * 3600 * 1000)

					const tags = this.uploader.generateMetadataTags(uploaded.url, expiryDate)
					await this.store.writeMetadataTags(filePath, tags)

					logger.info(`Uploaded local artwork and saved metadata: ${uploaded.url}`)
				}
				return { kind: "published", url: uploaded.url }
			}
		} catch (error) {
			logger.warn(`Could not publish local artwork: ${error}`)
		}

		return { kind: "publish-failed" }
	}

	/** Extract media data from the input */
	private extractMediaData(mediaInfo: VlcStatus | null): VlcStatus["media"] | null {
		if (!mediaInfo || typeof mediaInfo !== "object") {
			logger.info("No valid media info provided for cover art")
			return null
		}

		return mediaInfo.media
	}
}
