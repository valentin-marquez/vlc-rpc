import type { Client as DiscordClient } from "@main/features/discord"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { Tray } from "./app.tray"

const {
	show,
	close,
	minimize,
	isDestroyed,
	createBrowserWindow,
	onHeadersReceived,
	callbacks,
	ipcHandlers,
} = vi.hoisted(() => ({
	show: vi.fn(),
	close: vi.fn(),
	minimize: vi.fn(),
	isDestroyed: vi.fn(() => false),
	createBrowserWindow: vi.fn(),
	onHeadersReceived: vi.fn(),
	callbacks: new Map<string, (...args: unknown[]) => void>(),
	ipcHandlers: new Map<string, () => unknown>(),
}))

vi.mock("@electron-toolkit/utils", () => ({ is: { dev: false } }))
vi.mock("@main/core/config", () => ({
	configService: { get: (key: string) => key === "minimizeToTray" || key === "startWithSystem" },
}))
vi.mock("@main/core/logger", () => ({ logger: { info: () => {}, error: () => {} } }))
vi.mock("@main/core/ipc", () => ({
	registerHandler: (channel: string, handler: () => unknown) => {
		ipcHandlers.set(channel, handler)
	},
}))
vi.mock("electron", () => ({
	BrowserWindow: class {
		constructor() {
			createBrowserWindow()
		}
		show = show
		close = close
		minimize = minimize
		isDestroyed = isDestroyed
		isMinimized = () => false
		focus = vi.fn()
		on(event: string, callback: (...args: unknown[]) => void) {
			callbacks.set(event, callback)
		}
		webContents = { setWindowOpenHandler() {}, send() {} }
		loadFile() {}
	},
	session: { defaultSession: { webRequest: { onHeadersReceived } } },
	shell: {},
}))

import { Window } from "./app.window"

const APP_DATA_EXEC =
	"C:\\Users\\Test\\AppData\\Local\\Programs\\VLC Discord RP\\VLC Discord RP.exe"

function stubProcess(args: string[]): void {
	vi.stubGlobal(
		"process",
		Object.create(process, {
			platform: { value: "win32" },
			execPath: { value: APP_DATA_EXEC },
			argv: { value: [APP_DATA_EXEC, ...args] },
		}),
	)
}

beforeEach(() => {
	show.mockClear()
	close.mockClear()
	minimize.mockClear()
	isDestroyed.mockReset()
	isDestroyed.mockReturnValue(false)
	createBrowserWindow.mockClear()
	onHeadersReceived.mockClear()
	callbacks.clear()
	ipcHandlers.clear()
})

afterEach(() => {
	vi.unstubAllGlobals()
})

it.each([
	{ name: "a manual launch", args: [], visible: true },
	{ name: "a login launch", args: ["--autostart"], visible: false },
	{ name: "an argument that only contains the switch", args: ["--mode=--startup"], visible: true },
])("handles $name from an AppData install", async ({ args, visible }) => {
	stubProcess(args)

	const tray = { whenReady: async () => {} } as Tray
	const discord = { isConnected: () => true } as DiscordClient
	const created = await new Window(discord, tray).createWindow()

	if (visible) {
		expect(created).not.toBeNull()
		expect(createBrowserWindow).toHaveBeenCalledTimes(1)
		const ready = callbacks.get("ready-to-show")
		expect(ready).toBeDefined()
		ready?.()
		expect(show).toHaveBeenCalledTimes(1)
	} else {
		expect(created).toBeNull()
		expect(createBrowserWindow).not.toHaveBeenCalled()
		expect(show).not.toHaveBeenCalled()
	}
})

it("creates and shows the window when requested after an autostart login launch", async () => {
	stubProcess(["--autostart"])

	const tray = { whenReady: async () => {} } as Tray
	const discord = { isConnected: () => true } as DiscordClient
	const window = new Window(discord, tray)

	expect(await window.createWindow()).toBeNull()
	expect(createBrowserWindow).not.toHaveBeenCalled()

	window.showWindow()
	await Promise.resolve()
	await Promise.resolve()

	expect(createBrowserWindow).toHaveBeenCalledTimes(1)
	callbacks.get("ready-to-show")?.()
	expect(show).toHaveBeenCalledTimes(1)
})

it("closes instead of hiding on minimize to tray, notifies on closed, and recreates on demand", async () => {
	stubProcess([])

	const onClosed = vi.fn()
	const tray = { whenReady: async () => {} } as Tray
	const discord = { isConnected: () => true } as DiscordClient
	const window = new Window(discord, tray, onClosed)

	await window.createWindow()
	expect(createBrowserWindow).toHaveBeenCalledTimes(1)
	expect(onHeadersReceived).toHaveBeenCalledTimes(1)

	// Minimize via IPC closes when minimizeToTray is enabled.
	ipcHandlers.get("window:minimize")?.()
	expect(close).toHaveBeenCalledTimes(1)
	expect(minimize).not.toHaveBeenCalled()

	// OS minimize event also cancels minimize and closes the window.
	const preventDefault = vi.fn()
	callbacks.get("minimize")?.({ preventDefault })
	expect(preventDefault).toHaveBeenCalledTimes(1)
	expect(close).toHaveBeenCalledTimes(2)

	// Closing frees the reference and runs the cleanup callback.
	callbacks.get("closed")?.()
	expect(onClosed).toHaveBeenCalledTimes(1)

	// Opening again creates a fresh BrowserWindow without re-registering CSP.
	await window.createWindow({ forceShow: true })
	expect(createBrowserWindow).toHaveBeenCalledTimes(2)
	expect(onHeadersReceived).toHaveBeenCalledTimes(1)
})
