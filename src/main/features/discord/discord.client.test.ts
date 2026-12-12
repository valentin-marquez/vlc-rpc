import type { Clock } from "@main/core/clock"
import type { AppConfig } from "@shared/config/app-config"
import type { DiscordPresenceData } from "@shared/presence/presence.types"
import { afterEach, describe, expect, it, vi } from "vitest"

type Deferred<T = void> = {
	promise: Promise<T>
	resolve: (value: T) => void
	reject: (reason?: unknown) => void
}

function deferred<T = void>(): Deferred<T> {
	let resolve!: (value: T) => void
	let reject!: (reason?: unknown) => void
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

const { store, rpcClients, nextLoginImpls, FakeRpc } = vi.hoisted(() => {
	const rpcClients: FakeRpc[] = []
	const nextLoginImpls: Array<(rpc: FakeRpc) => Promise<void>> = []

	class FakeRpc {
		isConnected = false
		destroyed = 0
		loginCalls = 0
		setActivity = vi.fn(async () => ({ name: "VLC" }))
		clearActivity = vi.fn(async () => undefined)
		user: {
			setActivity: ReturnType<typeof vi.fn>
			clearActivity: ReturnType<typeof vi.fn>
		} | null = null

		private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>()
		private readonly loginImpl: (rpc: FakeRpc) => Promise<void>

		constructor() {
			this.loginImpl =
				nextLoginImpls.shift() ??
				(async (rpc) => {
					rpc.isConnected = true
					rpc.user = { setActivity: rpc.setActivity, clearActivity: rpc.clearActivity }
					rpc.emit("ready")
				})
			rpcClients.push(this)
		}

		on(event: string, fn: (...args: unknown[]) => void): this {
			const list = this.listeners.get(event) ?? []
			list.push(fn)
			this.listeners.set(event, list)
			return this
		}

		emit(event: string, ...args: unknown[]): void {
			for (const fn of this.listeners.get(event) ?? []) fn(...args)
		}

		async login(): Promise<void> {
			this.loginCalls++
			await this.loginImpl(this)
		}

		async destroy(): Promise<void> {
			this.destroyed++
			this.isConnected = false
		}
	}

	return {
		store: { value: {} as Record<string, unknown> },
		rpcClients,
		nextLoginImpls,
		FakeRpc,
	}
})

vi.mock("@xhayper/discord-rpc", () => ({
	StatusDisplayType: { DETAILS: 2 },
	Client: FakeRpc,
}))

vi.mock("@main/core/logger", () => ({
	logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

vi.mock("@main/core/config", () => ({
	configService: {
		get: (key?: keyof AppConfig) => (key ? store.value[key] : store.value),
		set: (key: keyof AppConfig, value: unknown) => {
			store.value[key] = value
		},
		delete: (key: keyof AppConfig) => {
			delete store.value[key]
		},
	},
}))

import { Client } from "./discord.client"

class FakeClock implements Clock {
	private currentMs = 0

	now(): number {
		return this.currentMs
	}

	advance(ms: number): void {
		this.currentMs += ms
	}
}

const HALF_HOUR_MS = 30 * 60 * 1000
const PRESENCE: DiscordPresenceData = { details: "Track", state: "Artist" }

function makeClient() {
	store.value = { rpcEnabled: true }
	const clock = new FakeClock()
	return { client: new Client(clock), clock }
}

function failNextLogins(count: number): void {
	for (let i = 0; i < count; i++) {
		nextLoginImpls.push(async () => {
			throw new Error("Could not connect")
		})
	}
}

function rpcAt(index: number) {
	const rpc = rpcClients[index]
	if (!rpc) throw new Error(`Expected RPC client at index ${index}`)
	return rpc
}

afterEach(() => {
	vi.useRealTimers()
	store.value = {}
	rpcClients.length = 0
	nextLoginImpls.length = 0
})

describe("Discord Client RPC state", () => {
	it("reports the presence enabled by default", () => {
		const { client } = makeClient()

		expect(client.isRpcEnabled()).toBe(true)
	})

	it("reports it off after disableRpc and on again after enableRpc", () => {
		const { client } = makeClient()

		client.disableRpc()
		expect(client.isRpcEnabled()).toBe(false)

		client.enableRpc()
		expect(client.isRpcEnabled()).toBe(true)
	})

	it("stays off for the whole temporary window and comes back on after it", () => {
		const { client, clock } = makeClient()

		client.disableRpcTemporary(30)
		expect(client.isRpcEnabled()).toBe(false)

		clock.advance(HALF_HOUR_MS - 1000)
		expect(client.isRpcEnabled()).toBe(false)

		clock.advance(1000)
		expect(client.isRpcEnabled()).toBe(true)
	})

	it("keeps the presence off during a temporary window even if rpcEnabled says true", () => {
		const { client } = makeClient()

		client.disableRpcTemporary(30)

		expect(store.value.rpcEnabled).toBe(true)
		expect(client.isRpcEnabled()).toBe(false)
	})

	it("drops the elapsed rpcDisabledUntil instead of leaving it in the config", () => {
		const { client, clock } = makeClient()

		client.disableRpcTemporary(30)
		clock.advance(HALF_HOUR_MS)

		expect(client.isRpcEnabled()).toBe(true)
		expect(store.value.rpcDisabledUntil).toBeUndefined()
	})

	it("clears a pending temporary window when the presence is enabled by hand", () => {
		const { client } = makeClient()

		client.disableRpcTemporary(30)
		client.enableRpc()

		expect(store.value.rpcDisabledUntil).toBeUndefined()
		expect(client.isRpcEnabled()).toBe(true)
	})

	it("refuses to send an update while the presence is disabled", async () => {
		const { client } = makeClient()
		const presence: DiscordPresenceData = { details: "x", state: "y" }

		client.disableRpc()

		expect(await client.update(presence)).toBe(false)
		expect(client.isConnected()).toBe(false)
	})
})

describe("Discord Client connection recovery and concurrency", () => {
	it("shares a single in-flight login across concurrent connect and forceReconnect calls", async () => {
		const gate = deferred()
		nextLoginImpls.push(async (rpc) => {
			await gate.promise
			rpc.isConnected = true
			rpc.user = { setActivity: rpc.setActivity, clearActivity: rpc.clearActivity }
			rpc.emit("ready")
		})
		const { client } = makeClient()

		const first = client.connect()
		const second = client.connect()
		const forced = client.forceReconnect()

		expect(rpcClients).toHaveLength(1)
		gate.resolve()

		expect(await Promise.all([first, second, forced])).toEqual([true, true, true])
		expect(rpcClients).toHaveLength(1)
		expect(client.isConnected()).toBe(true)
	})

	it("skips polling updates while a login is already in flight instead of queuing stale data", async () => {
		const gate = deferred()
		nextLoginImpls.push(async (rpc) => {
			await gate.promise
			rpc.isConnected = true
			rpc.user = { setActivity: rpc.setActivity, clearActivity: rpc.clearActivity }
			rpc.emit("ready")
		})
		const { client } = makeClient()

		const connecting = client.connect()
		expect(await client.update(PRESENCE)).toBe(false)

		gate.resolve()
		expect(await connecting).toBe(true)
		expect(rpcAt(0).setActivity).not.toHaveBeenCalled()
	})

	it("keeps a healthy connection intact when setActivity is rejected by Discord", async () => {
		vi.useFakeTimers()
		const { client } = makeClient()
		expect(await client.connect()).toBe(true)

		rpcAt(0).setActivity.mockRejectedValueOnce(new Error("Invalid activity"))
		expect(await client.update(PRESENCE)).toBe(false)
		expect(client.isConnected()).toBe(true)

		await vi.advanceTimersByTimeAsync(60_000)
		expect(rpcClients).toHaveLength(1)

		expect(await client.update(PRESENCE)).toBe(true)
		expect(rpcAt(0).setActivity).toHaveBeenCalledTimes(2)
	})

	it("disconnects and schedules a reconnect when setActivity or clearActivity fails on a dropped socket", async () => {
		vi.useFakeTimers()
		const { client } = makeClient()
		expect(await client.connect()).toBe(true)

		rpcAt(0).setActivity.mockImplementationOnce(async () => {
			rpcAt(0).isConnected = false
			throw new Error("Socket closed")
		})
		expect(await client.update(PRESENCE)).toBe(false)
		expect(client.isConnected()).toBe(false)

		await vi.advanceTimersByTimeAsync(5000)
		expect(rpcClients).toHaveLength(2)
		expect(rpcAt(0).destroyed).toBe(1)
		expect(client.isConnected()).toBe(true)

		rpcAt(1).clearActivity.mockImplementationOnce(async () => {
			rpcAt(1).isConnected = false
			throw new Error("Socket closed")
		})
		expect(await client.clear()).toBe(false)
		expect(client.isConnected()).toBe(false)

		await vi.advanceTimersByTimeAsync(5000)
		expect(rpcClients).toHaveLength(3)
		expect(rpcAt(1).destroyed).toBe(1)
		expect(client.isConnected()).toBe(true)
	})

	it("destroys a failed RPC client before scheduling a retry", async () => {
		vi.useFakeTimers()
		failNextLogins(1)
		const { client } = makeClient()

		expect(await client.connect()).toBe(false)
		expect(rpcClients).toHaveLength(1)
		expect(rpcAt(0).destroyed).toBe(1)
	})

	it("ignores events emitted by replaced RPC clients", async () => {
		vi.useFakeTimers()
		const { client } = makeClient()
		expect(await client.connect()).toBe(true)
		expect(await client.forceReconnect()).toBe(true)

		expect(rpcClients).toHaveLength(2)
		expect(rpcAt(0).destroyed).toBe(1)

		rpcAt(0).emit("disconnected")
		rpcAt(0).emit("error", new Error("stale error"))

		expect(client.isConnected()).toBe(true)
		await vi.advanceTimersByTimeAsync(60_000)
		expect(rpcClients).toHaveLength(2)
	})

	it("backs off retries from 5s up to 60s, continues past 10 attempts, and resets after connecting", async () => {
		vi.useFakeTimers()
		failNextLogins(12)
		const { client } = makeClient()

		expect(await client.connect()).toBe(false)
		expect(rpcClients).toHaveLength(1)

		// Expected intervals: 5s, 10s, 20s, 40s, 60s, 60s, ...
		const expectedDelays = [
			5000, 10000, 20000, 40000, 60000, 60000, 60000, 60000, 60000, 60000, 60000,
		]
		for (const [index, delay] of expectedDelays.entries()) {
			const attemptsSoFar = index + 1
			await vi.advanceTimersByTimeAsync(delay - 1)
			expect(rpcClients).toHaveLength(attemptsSoFar)

			await vi.advanceTimersByTimeAsync(1)
			expect(rpcClients).toHaveLength(attemptsSoFar + 1)
		}

		// 12th retry (past the old 10-attempt cap) succeeds.
		expect(client.isConnected()).toBe(false)
		await vi.advanceTimersByTimeAsync(60000)
		expect(rpcClients).toHaveLength(13)
		expect(client.isConnected()).toBe(true)

		// After a successful connection, backoff starts back at 5s.
		rpcAt(12).isConnected = false
		rpcAt(12).emit("disconnected")
		await vi.advanceTimersByTimeAsync(4999)
		expect(rpcClients).toHaveLength(13)
		await vi.advanceTimersByTimeAsync(1)
		expect(rpcClients).toHaveLength(14)
		expect(client.isConnected()).toBe(true)
	})

	it("does not let polling updates bypass a scheduled backoff timer", async () => {
		vi.useFakeTimers()
		failNextLogins(1)
		const { client } = makeClient()

		expect(await client.connect()).toBe(false)
		expect(rpcClients).toHaveLength(1)

		expect(await client.update(PRESENCE)).toBe(false)
		await vi.advanceTimersByTimeAsync(3000)
		expect(await client.update(PRESENCE)).toBe(false)
		expect(rpcClients).toHaveLength(1)

		await vi.advanceTimersByTimeAsync(2000)
		expect(rpcClients).toHaveLength(2)
		expect(client.isConnected()).toBe(true)
	})

	it("lets manual forceReconnect and direct connect run immediately while a retry is scheduled", async () => {
		vi.useFakeTimers()
		failNextLogins(1)
		const { client } = makeClient()

		expect(await client.connect()).toBe(false)
		expect(rpcClients).toHaveLength(1)

		// Manual reconnect cancels the 5s timer and connects immediately.
		expect(await client.forceReconnect()).toBe(true)
		expect(rpcClients).toHaveLength(2)
		expect(client.isConnected()).toBe(true)

		// Verify the canceled timer does not create an extra client later.
		await vi.advanceTimersByTimeAsync(60_000)
		expect(rpcClients).toHaveLength(2)

		// Same for direct connect() while a retry is scheduled.
		failNextLogins(1)
		expect(await client.forceReconnect()).toBe(false)
		expect(rpcClients).toHaveLength(3)

		expect(await client.connect()).toBe(true)
		expect(rpcClients).toHaveLength(4)
		expect(client.isConnected()).toBe(true)
	})

	it("destroys an in-flight login and schedules no retry when close() is called", async () => {
		vi.useFakeTimers()
		const gate = deferred()
		nextLoginImpls.push(async () => {
			await gate.promise
		})
		const { client } = makeClient()

		const connecting = client.connect()
		await client.close()

		gate.resolve()
		expect(await connecting).toBe(false)
		expect(client.isConnected()).toBe(false)
		expect(rpcAt(0).destroyed).toBeGreaterThanOrEqual(1)

		await vi.advanceTimersByTimeAsync(60_000)
		expect(rpcClients).toHaveLength(1)
	})
})
