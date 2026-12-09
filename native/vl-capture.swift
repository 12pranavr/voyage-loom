// vl-capture: records one display to an MP4 while leaving chosen windows
// (the Voyage Loom floating bubble) out of the picture.
//
//   vl-capture --out <file.mp4> [--marker <text>] [--max-width 2560] [--fps 30] [--bitrate 10000000]
//   vl-capture --list            prints the windows it can see, for troubleshooting
//   vl-capture --check           prints whether screen recording is allowed
//   vl-capture --request         asks macOS for screen recording access
//
// It talks in JSON lines on stdout and takes "pause", "resume" and "stop" on stdin.
// Closing stdin also stops it cleanly, so a recording is never left unfinished.

import AVFoundation
import AppKit
import CoreMedia
import Foundation
import ScreenCaptureKit

func emit(_ dict: [String: Any]) {
	guard let data = try? JSONSerialization.data(withJSONObject: dict),
		let line = String(data: data, encoding: .utf8)
	else { return }
	print(line)
	fflush(stdout)
}

func argument(_ name: String) -> String? {
	let args = CommandLine.arguments
	guard let i = args.firstIndex(of: "--\(name)"), i + 1 < args.count else { return nil }
	return args[i + 1]
}

let marker = argument("marker") ?? "Voyage Loom Bubble"

// Windows to keep out of the recording: anything titled with the marker, plus
// Chrome's always-on-top picture-in-picture windows (that is what the bubble is).
func isHidden(_ window: SCWindow) -> Bool {
	let title = window.title ?? ""
	if title.contains(marker) { return true }
	let bundle = window.owningApplication?.bundleIdentifier ?? ""
	let browser = bundle.hasPrefix("com.google.Chrome") || bundle.hasPrefix("com.brave.Browser")
		|| bundle.hasPrefix("com.microsoft.edgemac") || bundle.hasPrefix("company.thebrowser.Browser")
	return browser && window.windowLayer == Int(CGWindowLevelForKey(.floatingWindow))
}

final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate {
	let outURL: URL
	let fps: Int
	let maxWidth: Int
	let bitrate: Int
	let queue = DispatchQueue(label: "voyage-loom.capture")

	var stream: SCStream?
	var displayID: CGDirectDisplayID = 0
	var writer: AVAssetWriter?
	var input: AVAssetWriterInput?
	var size = (width: 0, height: 0)
	var started = false
	var finished = false
	var paused = false
	var pausedAt: Double = 0
	var pausedTotal: Double = 0
	var hiddenIDs = Set<CGWindowID>()
	var frames = 0

	init(outURL: URL, fps: Int, maxWidth: Int, bitrate: Int) {
		self.outURL = outURL
		self.fps = fps
		self.maxWidth = maxWidth
		self.bitrate = bitrate
	}

	func start() async throws {
		let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
		// Record the display the mouse pointer is on.
		let mouse = CGEvent(source: nil)?.location ?? .zero
		guard
			let display = content.displays.first(where: { CGDisplayBounds($0.displayID).contains(mouse) })
				?? content.displays.first
		else { throw NSError(domain: "vl-capture", code: 1, userInfo: [NSLocalizedDescriptionKey: "No display found"]) }
		displayID = display.displayID

		let hidden = content.windows.filter(isHidden)
		hiddenIDs = Set(hidden.map { $0.windowID })
		let filter = SCContentFilter(display: display, excludingWindows: hidden)

		let mode = CGDisplayCopyDisplayMode(display.displayID)
		var width = mode?.pixelWidth ?? display.width
		var height = mode?.pixelHeight ?? display.height
		if width > maxWidth {
			height = Int(Double(height) * Double(maxWidth) / Double(width))
			width = maxWidth
		}
		width -= width % 2
		height -= height % 2
		size = (width, height)

		let config = SCStreamConfiguration()
		config.width = width
		config.height = height
		config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
		config.showsCursor = true
		config.queueDepth = 6
		config.pixelFormat = kCVPixelFormatType_32BGRA

		try? FileManager.default.removeItem(at: outURL)
		let writer = try AVAssetWriter(outputURL: outURL, fileType: .mp4)
		let input = AVAssetWriterInput(
			mediaType: .video,
			outputSettings: [
				AVVideoCodecKey: AVVideoCodecType.h264,
				AVVideoWidthKey: width,
				AVVideoHeightKey: height,
				AVVideoCompressionPropertiesKey: [
					AVVideoAverageBitRateKey: bitrate,
					AVVideoExpectedSourceFrameRateKey: fps,
					AVVideoMaxKeyFrameIntervalKey: fps * 2,
					AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
				] as [String: Any],
			])
		input.expectsMediaDataInRealTime = true
		writer.add(input)
		self.writer = writer
		self.input = input

		let stream = SCStream(filter: filter, configuration: config, delegate: self)
		try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
		try await stream.startCapture()
		self.stream = stream
		watchWindows()
	}

	// The bubble can open, close or be recreated mid-recording, so keep the list fresh.
	func watchWindows() {
		Task {
			while !self.isFinished() {
				try? await Task.sleep(nanoseconds: 700_000_000)
				guard !self.isFinished(), let stream = self.stream,
					let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true),
					let display = content.displays.first(where: { $0.displayID == self.displayID })
				else { continue }
				let hidden = content.windows.filter(isHidden)
				let ids = Set(hidden.map { $0.windowID })
				if ids != self.hiddenIDs {
					self.hiddenIDs = ids
					try? await stream.updateContentFilter(SCContentFilter(display: display, excludingWindows: hidden))
				}
			}
		}
	}

	func isFinished() -> Bool { queue.sync { finished } }

	func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
		guard type == .screen, buffer.isValid, !finished, !paused else { return }
		guard
			let attachments = CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false)
				as? [[SCStreamFrameInfo: Any]],
			let raw = attachments.first?[.status] as? Int,
			SCFrameStatus(rawValue: raw) == .complete,
			let writer = writer, let input = input
		else { return }

		let pts = CMSampleBufferGetPresentationTimeStamp(buffer)
		if !started {
			guard writer.startWriting() else {
				emit(["event": "error", "message": writer.error?.localizedDescription ?? "Could not start the video file"])
				return
			}
			writer.startSession(atSourceTime: pts)
			started = true
			// When this first frame was shown, as wall-clock time, so other tracks can line up with it.
			let wall = Date().timeIntervalSince1970 - (CACurrentMediaTime() - pts.seconds)
			emit(["event": "started", "wall": wall * 1000, "width": size.width, "height": size.height])
		}
		guard input.isReadyForMoreMediaData else { return }
		if pausedTotal == 0 {
			if input.append(buffer) { frames += 1 }
			return
		}
		// Close the gap left by pauses.
		var timing = CMSampleTimingInfo(
			duration: CMSampleBufferGetDuration(buffer),
			presentationTimeStamp: CMTimeSubtract(pts, CMTime(seconds: pausedTotal, preferredTimescale: 600)),
			decodeTimeStamp: .invalid)
		var shifted: CMSampleBuffer?
		CMSampleBufferCreateCopyWithNewTiming(
			allocator: kCFAllocatorDefault, sampleBuffer: buffer, sampleTimingEntryCount: 1,
			sampleTimingArray: &timing, sampleBufferOut: &shifted)
		if let shifted = shifted, input.append(shifted) { frames += 1 }
	}

	func stream(_ stream: SCStream, didStopWithError error: Error) {
		emit(["event": "error", "message": error.localizedDescription])
		Task {
			await self.stop()
			exit(1)
		}
	}

	func pause() {
		queue.sync {
			guard !paused else { return }
			paused = true
			pausedAt = CACurrentMediaTime()
		}
		emit(["event": "paused"])
	}

	func resume() {
		queue.sync {
			guard paused else { return }
			pausedTotal += CACurrentMediaTime() - pausedAt
			paused = false
		}
		emit(["event": "resumed"])
	}

	func stop() async {
		let already: Bool = queue.sync {
			let was = finished
			finished = true
			return was
		}
		if already { return }
		try? await stream?.stopCapture()
		var ok = false
		if started, let writer = writer, let input = input {
			input.markAsFinished()
			await writer.finishWriting()
			ok = writer.status == .completed
		}
		emit(["event": "stopped", "ok": ok, "frames": frames])
	}
}

// ---------- entry ----------

// --check reports whether macOS allows screen recording, without asking.
// --request makes macOS show its prompt and add this app to the Screen Recording list.
if CommandLine.arguments.contains("--check") || CommandLine.arguments.contains("--request") {
	var granted = CGPreflightScreenCaptureAccess()
	if !granted && CommandLine.arguments.contains("--request") {
		granted = CGRequestScreenCaptureAccess()
	}
	emit(["granted": granted])
	exit(0)
}

if CommandLine.arguments.contains("--list") {
	Task {
		do {
			let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
			for w in content.windows where w.frame.width > 60 && w.frame.height > 40 {
				emit([
					"owner": w.owningApplication?.applicationName ?? "",
					"bundle": w.owningApplication?.bundleIdentifier ?? "",
					"title": w.title ?? "",
					"layer": w.windowLayer,
					"frame": [w.frame.origin.x, w.frame.origin.y, w.frame.width, w.frame.height],
					"hidden": isHidden(w),
				])
			}
			exit(0)
		} catch {
			emit(["event": "error", "message": error.localizedDescription, "permission": !CGPreflightScreenCaptureAccess()])
			exit(2)
		}
	}
	dispatchMain()
}

guard let outPath = argument("out") else {
	emit(["event": "error", "message": "Missing --out"])
	exit(64)
}

if !CGPreflightScreenCaptureAccess() {
	// Makes macOS show its own prompt and add this app to the Screen Recording list.
	CGRequestScreenCaptureAccess()
	emit(["event": "error", "permission": true, "message": "Screen recording is not allowed yet"])
	exit(3)
}

let recorder = Recorder(
	outURL: URL(fileURLWithPath: outPath),
	fps: Int(argument("fps") ?? "") ?? 30,
	maxWidth: Int(argument("max-width") ?? "") ?? 2560,
	bitrate: Int(argument("bitrate") ?? "") ?? 10_000_000)

Task {
	do {
		try await recorder.start()
	} catch {
		emit(["event": "error", "message": error.localizedDescription, "permission": !CGPreflightScreenCaptureAccess()])
		exit(2)
	}
}

// Commands from the server. End of input means "stop".
Thread {
	while let line = readLine() {
		switch line.trimmingCharacters(in: .whitespaces) {
		case "pause": recorder.pause()
		case "resume": recorder.resume()
		case "stop":
			Task {
				await recorder.stop()
				exit(0)
			}
			return
		default: break
		}
	}
	Task {
		await recorder.stop()
		exit(0)
	}
}.start()

signal(SIGTERM, SIG_IGN)
let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
term.setEventHandler {
	Task {
		await recorder.stop()
		exit(0)
	}
}
term.resume()

dispatchMain()
