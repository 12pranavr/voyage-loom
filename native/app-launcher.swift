// Voyage Loom.app: a small Mac app that starts the local engine (server.mjs)
// if it is not already running, and opens Voyage Loom in its own window.
// Clicking the Dock icon again shows the window that is already open; a new window
// is opened only when there is none. Quitting stops the engine.

import AppKit

let port = 4747
let appURL = "http://localhost:\(port)"

final class AppDelegate: NSObject, NSApplicationDelegate {
	var server: Process?
	// The folder that holds server.mjs: the one this .app sits in.
	let appDir = Bundle.main.bundleURL.deletingLastPathComponent()

	func applicationDidFinishLaunching(_ notification: Notification) {
		buildMenu()
		DispatchQueue.global().async {
			if !self.isRunning() {
				guard self.startServer() else { return }
			}
			DispatchQueue.main.async { self.showWindow() }
		}
	}

	func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
		showWindow()
		return true
	}

	var chrome: NSRunningApplication? {
		NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.Chrome").first
	}

	// Asks Chrome to bring the Voyage Loom window to the front.
	// Returns "found" or "none", or nil when macOS has not allowed this app to talk to Chrome.
	func raiseExistingWindow() -> String? {
		guard chrome != nil else { return "none" }
		let source = """
		tell application "Google Chrome"
			repeat with w in windows
				try
					if (URL of active tab of w) starts with "\(appURL)" then
						if minimized of w then set minimized of w to false
						set index of w to 1
						activate
						return "found"
					end if
				end try
			end repeat
		end tell
		return "none"
		"""
		var error: NSDictionary?
		let result = NSAppleScript(source: source)?.executeAndReturnError(&error)
		if error != nil { return nil }
		return result?.stringValue
	}

	// How many Voyage Loom windows the engine can see right now (each open window keeps a line to it).
	func openWindowCount() -> Int {
		guard let url = URL(string: "\(appURL)/api/windows") else { return 0 }
		var request = URLRequest(url: url)
		request.timeoutInterval = 1.5
		let done = DispatchSemaphore(value: 0)
		var count = 0
		URLSession.shared.dataTask(with: request) { data, _, _ in
			if let data = data, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
				count = json["open"] as? Int ?? 0
			}
			done.signal()
		}.resume()
		_ = done.wait(timeout: .now() + 2.5)
		return count
	}

	// One window only: show the one that is open, and open a new one only when there is none.
	@objc func showWindow() {
		if raiseExistingWindow() == "found" { return }
		if openWindowCount() > 0, let chrome = chrome {
			if #available(macOS 14.0, *) {
				NSApp.yieldActivation(to: chrome)
				chrome.activate()
			} else {
				chrome.activate(options: [.activateIgnoringOtherApps])
			}
			return
		}
		openWindow()
	}

	@objc func newWindow() { openWindow() }

	func applicationWillTerminate(_ notification: Notification) {
		guard let server = server, server.isRunning else { return }
		server.terminate() // the engine closes any recording file cleanly on SIGTERM
		let deadline = Date().addingTimeInterval(5)
		while server.isRunning && Date() < deadline { usleep(100_000) }
	}

	func isRunning() -> Bool {
		guard let url = URL(string: "\(appURL)/api/health") else { return false }
		var request = URLRequest(url: url)
		request.timeoutInterval = 1.5
		let done = DispatchSemaphore(value: 0)
		var ok = false
		URLSession.shared.dataTask(with: request) { data, response, _ in
			ok = (response as? HTTPURLResponse)?.statusCode == 200
			done.signal()
		}.resume()
		_ = done.wait(timeout: .now() + 2.5)
		return ok
	}

	func findNode() -> String? {
		let home = FileManager.default.homeDirectoryForCurrentUser.path
		let candidates = ["\(home)/.local/bin/node", "/opt/homebrew/bin/node", "/usr/local/bin/node", "\(home)/.volta/bin/node", "/usr/bin/node"]
		if let found = candidates.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) { return found }
		// Last resort: ask the user's login shell.
		let shell = Process()
		shell.executableURL = URL(fileURLWithPath: "/bin/zsh")
		shell.arguments = ["-lc", "command -v node"]
		let pipe = Pipe()
		shell.standardOutput = pipe
		shell.standardError = FileHandle.nullDevice
		guard (try? shell.run()) != nil else { return nil }
		shell.waitUntilExit()
		let path = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?
			.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
		return FileManager.default.isExecutableFile(atPath: path) ? path : nil
	}

	func startServer() -> Bool {
		guard FileManager.default.fileExists(atPath: appDir.appendingPathComponent("server.mjs").path) else {
			fail("Voyage Loom.app must stay inside the Voyage Loom folder, next to server.mjs.")
			return false
		}
		guard let node = findNode() else {
			fail("Node.js was not found on this Mac, so Voyage Loom cannot start.")
			return false
		}
		let process = Process()
		process.executableURL = URL(fileURLWithPath: node)
		process.arguments = ["server.mjs"]
		process.currentDirectoryURL = appDir
		var env = ProcessInfo.processInfo.environment
		env["VOYAGE_LOOM_RUNNER"] = "Voyage Loom"
		env["PATH"] = "\((node as NSString).deletingLastPathComponent):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
		process.environment = env
		let logURL = appDir.appendingPathComponent(".voyage-loom.log")
		FileManager.default.createFile(atPath: logURL.path, contents: nil)
		if let log = try? FileHandle(forWritingTo: logURL) {
			process.standardOutput = log
			process.standardError = log
		}
		do {
			try process.run()
		} catch {
			fail("Voyage Loom could not start: \(error.localizedDescription)")
			return false
		}
		server = process
		for _ in 0..<80 {
			if isRunning() { return true }
			if !process.isRunning { break }
			usleep(150_000)
		}
		fail("Voyage Loom did not start. Details are in .voyage-loom.log in the Voyage Loom folder.")
		return false
	}

	func openWindow() {
		// Its own window, without tabs or an address bar.
		let open = Process()
		open.executableURL = URL(fileURLWithPath: "/usr/bin/open")
		open.arguments = ["-na", "Google Chrome", "--args", "--app=\(appURL)"]
		open.standardError = FileHandle.nullDevice
		if (try? open.run()) != nil {
			open.waitUntilExit()
			if open.terminationStatus == 0 { return }
		}
		if let url = URL(string: appURL) { NSWorkspace.shared.open(url) }
	}

	func fail(_ message: String) {
		DispatchQueue.main.async {
			let alert = NSAlert()
			alert.messageText = "Voyage Loom"
			alert.informativeText = message
			alert.runModal()
			NSApp.terminate(nil)
		}
	}

	func buildMenu() {
		let main = NSMenu()
		let appItem = NSMenuItem()
		main.addItem(appItem)
		let menu = NSMenu()
		let openItem = NSMenuItem(title: "Show Voyage Loom", action: #selector(showWindow), keyEquivalent: "o")
		openItem.target = self
		menu.addItem(openItem)
		let newItem = NSMenuItem(title: "Open Another Window", action: #selector(newWindow), keyEquivalent: "n")
		newItem.target = self
		menu.addItem(newItem)
		menu.addItem(.separator())
		menu.addItem(NSMenuItem(title: "Quit Voyage Loom", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
		appItem.submenu = menu
		NSApp.mainMenu = main
	}
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
