import { join } from "node:path"
import { is } from "@electron-toolkit/utils"
import { configService } from "@main/core/config"
import { registerHandler } from "@main/core/ipc"
import { logger } from "@main/core/logger"
import type { Client as DiscordClient } from "@main/features/discord"
import { BrowserWindow, session, shell } from "electron"
import { Startup } from "./app.startup"
import type { Tray } from "./app.tray"

export class Window {
	private mainWindow: BrowserWindow | null = null
	private pendingWindow: Promise<BrowserWindow | null> | null = null
	private showRequested = false
	private cspConfigured = false

	constructor(
		private readonly discord: DiscordClient,
		private readonly tray: Tray,
		private readonly onWindowClosed?: () => void,
	) {
		this.registerIpcHandlers()
	}

	private registerIpcHandlers(): void {
		registerHandler("window:minimize", () => {
			if (configService.get("minimizeToTray")) {
				this.mainWindow?.close()
			} else {
				this.mainWindow?.minimize()
			}
			return undefined
		})

		registerHandler("window:maximize", () => {
			if (this.mainWindow?.isMaximized()) {
				this.mainWindow.unmaximize()
			} else {
				this.mainWindow?.maximize()
			}
			return undefined
		})

		registerHandler("window:close", () => {
			this.mainWindow?.close()
			return undefined
		})

		registerHandler("window:is-maximized", () => {
			return this.mainWindow?.isMaximized() || false
		})

		registerHandler("system:platform", () => {
			return process.platform
		})
	}

	private shouldStartMinimized(): boolean {
		const isFirstRun = configService.get("isFirstRun")
		const minimizeToTray = configService.get("minimizeToTray")
		const startWithSystem = configService.get("startWithSystem")
		const launchedAtStartup = Startup.wasLaunchedAtLogin()

		return !isFirstRun && minimizeToTray && startWithSystem && launchedAtStartup
	}

	private configureCsp(): void {
		if (this.cspConfigured) {
			return
		}
		this.cspConfigured = true

		session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
			callback({
				responseHeaders: {
					...details.responseHeaders,
					"Content-Security-Policy": [
						`default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:;`,
					],
				},
			})
		})
	}

	public async createWindow(options?: { forceShow?: boolean }): Promise<BrowserWindow | null> {
		if (options?.forceShow) {
			this.showRequested = true
		}

		if (this.mainWindow && !this.mainWindow.isDestroyed()) {
			return this.mainWindow
		}

		if (this.pendingWindow) {
			return this.pendingWindow
		}

		const pending = this.openWindow()
		this.pendingWindow = pending
		try {
			return await pending
		} finally {
			if (this.pendingWindow === pending) {
				this.pendingWindow = null
			}
		}
	}

	private async openWindow(): Promise<BrowserWindow | null> {
		await this.tray.whenReady()

		const forceShow = this.showRequested
		this.showRequested = false

		if (!forceShow && this.shouldStartMinimized()) {
			logger.info("Starting minimized to system tray (launched at system startup)")
			return null
		}

		this.configureCsp()

		const backgroundColor = "#000000" // the chrome plane, so the launch flash matches the rail

		const mainWindow = new BrowserWindow({
			width: 900,
			height: 680,
			minWidth: 750,
			minHeight: 600,
			show: false,
			autoHideMenuBar: true,
			backgroundColor,
			titleBarStyle: "hidden",
			trafficLightPosition: { x: 10, y: 10 },
			frame: false,
			roundedCorners: true,
			transparent: false,
			center: true,
			webPreferences: {
				preload: join(__dirname, "../preload/index.js"),
				sandbox: false,
				contextIsolation: true,
				nodeIntegration: false,
			},
		})
		this.mainWindow = mainWindow

		mainWindow.on("maximize", () => {
			this.mainWindow?.webContents.send("window:maximized-change", true)
		})

		mainWindow.on("unmaximize", () => {
			this.mainWindow?.webContents.send("window:maximized-change", false)
		})

		mainWindow.on("ready-to-show", () => {
			logger.info("Showing main window")
			this.mainWindow?.show()
		})

		mainWindow.webContents.setWindowOpenHandler((details) => {
			shell.openExternal(details.url)
			return { action: "deny" }
		})

		// Destroying the window when sending it to the tray lets Chromium drop the
		// renderer process instead of keeping it alive while nobody is looking.
		// @ts-ignore - 'minimize' event exists but TypeScript definitions might be incomplete
		mainWindow.on("minimize", (event: Electron.Event) => {
			if (configService.get("minimizeToTray")) {
				event.preventDefault()
				mainWindow.close()
			}
		})

		mainWindow.on("closed", () => {
			if (this.mainWindow === mainWindow) {
				this.mainWindow = null
			}
			this.onWindowClosed?.()
		})

		mainWindow.on("focus", () => {
			if (!this.discord.isConnected()) {
				logger.info("Window focused, trying to reconnect to Discord")
				this.discord.connect().catch((error) => {
					logger.error(`Failed to reconnect to Discord on window focus: ${error}`)
				})
			}
		})

		mainWindow.on("show", () => {
			if (!this.discord.isConnected()) {
				logger.info("Window shown, trying to reconnect to Discord")
				this.discord.connect().catch((error) => {
					logger.error(`Failed to reconnect to Discord when showing window: ${error}`)
				})
			}
		})

		if (is.dev && process.env.ELECTRON_RENDERER_URL) {
			mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
		} else {
			mainWindow.loadFile(join(__dirname, "../renderer/index.html"))
		}

		logger.info("Main window created")
		return mainWindow
	}

	public showWindow(): void {
		if (!this.mainWindow || this.mainWindow.isDestroyed()) {
			void this.createWindow({ forceShow: true })
		} else {
			this.mainWindow.show()
			if (this.mainWindow.isMinimized()) {
				this.mainWindow.restore()
			}
			this.mainWindow.focus()
		}
	}
}
