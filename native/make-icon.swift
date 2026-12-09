// Draws the Voyage Loom icon at one size: make-icon <pixels> <out.png>
import AppKit

let size = CGFloat(Int(CommandLine.arguments[1]) ?? 1024)
let out = CommandLine.arguments[2]
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size), pixelsHigh: Int(size), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let s = size / 1024
// Rounded dark tile, with the margin macOS icons use.
let tile = NSBezierPath(roundedRect: NSRect(x: 100 * s, y: 100 * s, width: 824 * s, height: 824 * s), xRadius: 185 * s, yRadius: 185 * s)
NSColor(calibratedRed: 0.07, green: 0.075, blue: 0.09, alpha: 1).setFill()
tile.fill()
// Screen outline.
let screen = NSBezierPath(roundedRect: NSRect(x: 250 * s, y: 370 * s, width: 524 * s, height: 360 * s), xRadius: 56 * s, yRadius: 56 * s)
screen.lineWidth = 40 * s
NSColor(calibratedRed: 0.93, green: 0.92, blue: 0.9, alpha: 1).setStroke()
screen.stroke()
// Camera bubble, bottom right, with a dark ring so it reads against the outline.
let ring = NSBezierPath(ovalIn: NSRect(x: 560 * s, y: 270 * s, width: 250 * s, height: 250 * s))
NSColor(calibratedRed: 0.07, green: 0.075, blue: 0.09, alpha: 1).setFill()
ring.fill()
let bubble = NSBezierPath(ovalIn: NSRect(x: 592 * s, y: 302 * s, width: 186 * s, height: 186 * s))
NSColor(calibratedRed: 1.0, green: 0.35, blue: 0.17, alpha: 1).setFill()
bubble.fill()
NSGraphicsContext.current = nil
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
