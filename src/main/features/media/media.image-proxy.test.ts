import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@main/core/logger", () => ({
	logger: { info: () => {}, warn: () => {}, error: () => {} },
}))

import { ImageProxy } from "./media.image-proxy"

const mockFetch = vi.fn()

function imageResponse(body: string, contentType = "image/png"): Response {
	return new Response(Buffer.from(body), {
		status: 200,
		headers: { "content-type": contentType },
	})
}

beforeEach(() => {
	vi.useFakeTimers()
	vi.setSystemTime(new Date("2026-01-01T00:00:00Z"))
	mockFetch.mockReset()
	vi.stubGlobal("fetch", mockFetch)
})

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

describe("ImageProxy cache bounds", () => {
	it("reuses cached images and refreshes LRU order on hit", async () => {
		mockFetch.mockImplementation(async (url: string) => imageResponse(`img:${url}`))
		const proxy = new ImageProxy(2, 3600)

		const a1 = await proxy.getImageAsDataUrl("https://example.com/a.png")
		await proxy.getImageAsDataUrl("https://example.com/b.png")
		// Touch a so b becomes least recently used.
		const a2 = await proxy.getImageAsDataUrl("https://example.com/a.png")
		expect(a2).toBe(a1)
		expect(mockFetch).toHaveBeenCalledTimes(2)

		// Adding c evicts b, not a.
		await proxy.getImageAsDataUrl("https://example.com/c.png")
		expect(mockFetch).toHaveBeenCalledTimes(3)

		await proxy.getImageAsDataUrl("https://example.com/a.png")
		expect(mockFetch).toHaveBeenCalledTimes(3)

		await proxy.getImageAsDataUrl("https://example.com/b.png")
		expect(mockFetch).toHaveBeenCalledTimes(4)
	})

	it("drops expired entries after the TTL elapses", async () => {
		mockFetch.mockImplementation(async () => imageResponse("payload"))
		const proxy = new ImageProxy(5, 60)

		await proxy.getImageAsDataUrl("https://example.com/cover.png")
		expect(mockFetch).toHaveBeenCalledTimes(1)

		vi.advanceTimersByTime(61_000)

		await proxy.getImageAsDataUrl("https://example.com/cover.png")
		expect(mockFetch).toHaveBeenCalledTimes(2)
	})

	it("evicts all entries when cleared", async () => {
		mockFetch.mockImplementation(async () => imageResponse("payload"))
		const proxy = new ImageProxy(5, 3600)

		await proxy.getImageAsDataUrl("https://example.com/cover.png")
		expect(mockFetch).toHaveBeenCalledTimes(1)

		proxy.clear()

		await proxy.getImageAsDataUrl("https://example.com/cover.png")
		expect(mockFetch).toHaveBeenCalledTimes(2)
	})
})
