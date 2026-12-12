import { promises as fs } from "node:fs"
import { fileURLToPath } from "node:url"
import { logger } from "@main/core/logger"

const DEFAULT_CACHE_TTL_SECONDS = 3600
const DEFAULT_MAX_CACHE_ENTRIES = 20

/**
 * Images reach the renderer as data URLs: the window's Content Security Policy
 * allows `data:` and `blob:` for images and nothing remote.
 */
export class ImageProxy {
	private cache: Map<string, { dataUrl: string; timestamp: number }> = new Map()
	private readonly cacheTtl: number
	private readonly maxEntries: number

	constructor(maxEntries = DEFAULT_MAX_CACHE_ENTRIES, cacheTtl = DEFAULT_CACHE_TTL_SECONDS) {
		this.maxEntries = maxEntries
		this.cacheTtl = cacheTtl
		logger.info("Image proxy service initialized")
	}

	public clear(): void {
		this.cache.clear()
	}

	public async getImageAsDataUrl(source: string | null | undefined): Promise<string | null> {
		if (!source) {
			return null
		}

		const nowSeconds = Math.floor(Date.now() / 1000)
		const cached = this.cache.get(source)
		if (cached) {
			if (nowSeconds - cached.timestamp < this.cacheTtl) {
				// Refresh insertion order so eviction drops the least recently used entry.
				this.cache.delete(source)
				this.cache.set(source, cached)
				logger.info(`Using cached image data for: ${this.sanitizeUrl(source)}`)
				return cached.dataUrl
			}
			this.cache.delete(source)
		}

		try {
			let buffer: Buffer
			let contentType: string

			if (source.startsWith("file://")) {
				const filePath = fileURLToPath(source)
				logger.info(`Loading local file: ${this.sanitizeUrl(filePath)}`)
				buffer = await fs.readFile(filePath)
				contentType = this.getContentTypeFromFileName(filePath)
			} else if (source.startsWith("http://") || source.startsWith("https://")) {
				logger.info(`Fetching remote image: ${this.sanitizeUrl(source)}`)
				const response = await fetch(source, {
					headers: {
						"User-Agent": "VLC-Discord-RP/3.0 (https://github.com/valeriko777/vlc-discord-rp)",
					},
				})

				if (!response.ok) {
					throw new Error(`Failed to fetch image: ${response.status} ${response.statusText}`)
				}

				buffer = Buffer.from(await response.arrayBuffer())
				contentType =
					response.headers.get("content-type") || this.getContentTypeFromFileName(source)
			} else {
				logger.warn(`Unsupported image source format: ${this.sanitizeUrl(source)}`)
				return null
			}

			const dataUrl = `data:${contentType};base64,${buffer.toString("base64")}`

			const storedAt = Math.floor(Date.now() / 1000)
			this.storeInCache(source, dataUrl, storedAt)

			return dataUrl
		} catch (error) {
			logger.error(
				`Error converting image to data URL: ${error}, Source: ${this.sanitizeUrl(source)}`,
			)
			return null
		}
	}

	private storeInCache(source: string, dataUrl: string, nowSeconds: number): void {
		if (this.maxEntries <= 0) {
			return
		}

		for (const [key, entry] of this.cache) {
			if (nowSeconds - entry.timestamp >= this.cacheTtl) {
				this.cache.delete(key)
			}
		}

		this.cache.delete(source)
		while (this.cache.size >= this.maxEntries) {
			const oldestKey = this.cache.keys().next().value
			if (oldestKey === undefined) {
				break
			}
			this.cache.delete(oldestKey)
		}

		this.cache.set(source, {
			dataUrl,
			timestamp: nowSeconds,
		})
	}

	private getContentTypeFromFileName(fileName: string): string {
		const extension = fileName.toLowerCase().split(".").pop() || ""

		switch (extension) {
			case "jpg":
			case "jpeg":
				return "image/jpeg"
			case "png":
				return "image/png"
			case "gif":
				return "image/gif"
			case "webp":
				return "image/webp"
			case "bmp":
				return "image/bmp"
			default:
				return "image/jpeg"
		}
	}

	/** A local path is logged as its last two segments: the rest is the user's disk. */
	private sanitizeUrl(url: string): string {
		if (url.startsWith("file://") || (!url.startsWith("http://") && !url.startsWith("https://"))) {
			const parts = url.split(/[/\\]/)
			return `.../${parts.slice(-2).join("/")}`
		}

		return url
	}
}
