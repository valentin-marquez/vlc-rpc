import type { Client as DiscordClient } from "@main/features/discord"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { Tray } from "./app.tray"

const { show, callbacks } = vi.hoisted(() => ({
	show: vi.fn(),
	callbacks: new Map<string, () => void>(),
}))

vi.mock("@electron-toolkit/utils", () => ({ is: { dev: false } }))
vi.mock("@main/core/config", () => ({
	configService: { get: (key: string) => key === "minimizeToTray" || key === "startWithSystem" },
}))
vi.mock("@main/core/logger", () => ({ logger: { info: () => {} } }))
vi.mock("@main/core/ipc", () => ({ registerHandler: () => {} }))
vi.mock("electron", () => ({
	BrowserWindow: class {
		show = show
		on(event: string, callback: () => void) {
			callbacks.set(event, callback)
		}
		webContents = { setWindowOpenHandler() {} }
		loadFile() {}
	},
	app: {},
	session: { defaultSession: { webRequest: { onHeadersReceived() {} } } },
	shell: {},
}))

import { Window } from "./app.window"

beforeEach(() => {
	show.mockClear()
	callbacks.clear()
})

afterEach(() => {
	vi.unstubAllGlobals()
})

it.each([
	{ name: "a manual launch", args: [], visible: true },
	{ name: "a login launch", args: ["--autostart"], visible: false },
	{ name: "an argument that only contains the switch", args: ["--mode=--startup"], visible: true },
])("handles $name from an AppData install", async ({ args, visible }) => {
	const execPath = "C:\\Users\\Test\\AppData\\Local\\Programs\\VLC Discord RP\\VLC Discord RP.exe"
	vi.stubGlobal(
		"process",
		Object.create(process, {
			platform: { value: "win32" },
			execPath: { value: execPath },
			argv: { value: [execPath, ...args] },
		}),
	)

	const tray = { whenReady: async () => {} } as Tray
	const discord = { isConnected: () => true } as DiscordClient
	await new Window(discord, tray).createWindow()
	const ready = callbacks.get("ready-to-show")
	expect(ready).toBeDefined()
	ready?.()
	expect(show).toHaveBeenCalledTimes(visible ? 1 : 0)
})
