#!/bin/zsh
# Builds "Voyage Loom.app" in this folder: the app you open from the Dock.
# Needs Xcode (for the Swift compiler). Run again after pulling new code.
set -e
cd "$(dirname "$0")/.."
APP="Voyage Loom.app"
BUILD="$(mktemp -d)"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" bin

swiftc -O -swift-version 5 -o "$APP/Contents/MacOS/Voyage Loom" native/app-launcher.swift
swiftc -O -swift-version 5 -o bin/vl-capture native/vl-capture.swift

swiftc -O -swift-version 5 -o "$BUILD/make-icon" native/make-icon.swift
mkdir -p "$BUILD/icon.iconset"
for size in 16 32 128 256 512; do
	"$BUILD/make-icon" $size "$BUILD/icon.iconset/icon_${size}x${size}.png"
	"$BUILD/make-icon" $((size * 2)) "$BUILD/icon.iconset/icon_${size}x${size}@2x.png"
done
iconutil -c icns "$BUILD/icon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleName</key><string>Voyage Loom</string>
	<key>CFBundleDisplayName</key><string>Voyage Loom</string>
	<key>CFBundleIdentifier</key><string>com.voyagefilmmakers.voyageloom</string>
	<key>CFBundleExecutable</key><string>Voyage Loom</string>
	<key>CFBundleIconFile</key><string>AppIcon</string>
	<key>CFBundlePackageType</key><string>APPL</string>
	<key>CFBundleShortVersionString</key><string>0.4.0</string>
	<key>CFBundleVersion</key><string>4</string>
	<key>LSMinimumSystemVersion</key><string>13.0</string>
	<key>NSHighResolutionCapable</key><true/>
	<key>NSAppleEventsUsageDescription</key><string>Voyage Loom uses this to bring its open window to the front instead of opening another one.</string>
	<key>LSApplicationCategoryType</key><string>public.app-category.video</string>
</dict>
</plist>
PLIST

# Signed by its name, not by the exact build, so macOS keeps Screen Recording and other
# permissions when the app is rebuilt.
codesign --force --deep --sign - -r='designated => identifier "com.voyagefilmmakers.voyageloom"' "$APP" 2>/dev/null
rm -rf "$BUILD"
echo "Built $APP"
