# Voyage Loom

Your own screen recorder and editor for the Mac. No time limit, every recording stays on your Mac,
and nothing is uploaded unless you press **Share**.

- Record your screen, your camera and your voice, with a floating bubble only you can see.
- Edit on a timeline: "Me full screen", "Screen + me", "Screen only", and Cut, on any range.
- Export an MP4 up to 4K.
- Share a finished video with a client on a page you design, or share the **editor itself** with
  another editor through a link.

## Contents

1. [What you need](#what-you-need)
2. [Install it](#install-it)
3. [Allow it once](#allow-it-once)
4. [Record](#record)
5. [Edit](#edit)
6. [Export](#export)
7. [Share](#share)
8. [If someone sent you an editor link](#if-someone-sent-you-an-editor-link)
9. [Folders and import](#folders-and-import)
10. [Where things are](#where-things-are)
11. [If something is not working](#if-something-is-not-working)
12. [Update to the newest version](#update-to-the-newest-version)
13. [Set up share links on your own account](#set-up-share-links-on-your-own-account)
14. [Shortcuts](#shortcuts)
15. [For developers](#for-developers)

## What you need

- A Mac with macOS 13 or newer.
- **Google Chrome**. Voyage Loom opens in a Chrome window of its own.
- **Node.js** 22 or newer ([nodejs.org](https://nodejs.org)).
- **Xcode Command Line Tools**, to build the Mac app once. Install them with:

```bash
xcode-select --install
```

## Install it

1. Get the folder. Either press **Code → Download ZIP** on GitHub and unzip it, or run:

```bash
git clone https://github.com/12pranavr/voyage-loom.git "Voyage Loom"
```

2. Open Terminal in that folder and install what the app needs:

```bash
npm install
```

3. Build the Mac app (about a minute):

```bash
./scripts/build-app.sh
```

4. **Voyage Loom.app** is now in the folder. Drag it to the Dock once and open it from there.
   Keep the app inside the Voyage Loom folder: it starts the engine that sits next to it.

If you cannot build the app, double-click **Start Voyage Loom.command** instead. It installs and
starts everything and opens Voyage Loom in Chrome. Stop it with **Stop Voyage Loom.command**.

## Allow it once

Open **Setup checklist** in the sidebar. It lists what still needs allowing, with a button for each.
The New recording screen shows the same reminders until everything is allowed.

| What | Who asks | What to do |
| --- | --- | --- |
| Camera and microphone | Chrome | Press **Allow** when Chrome asks. |
| Whole-screen recording | macOS | Press **Allow screen recording**, turn on **Voyage Loom** in *Screen & System Audio Recording*, then press **Check again**. If you use the fallback launcher, the switch is called **Terminal**. |
| Control Google Chrome | macOS | Press **Allow**. This is how clicking the app icon brings the open window to the front instead of opening another one. |
| Floating bubble | Chrome | Nothing to allow; it needs a recent Chrome. |

Recording **A window or tab** uses Chrome's own picker and needs no macOS permission.

## Record

1. Press **Record screen + camera** (or **Camera only** for just you, full frame).
2. Pick your camera and microphone. The preview shows how the video will look: drag the bubble
   where you want it, set its size and shape, mirror it, or switch it off.
3. Choose **Whole screen** or **A window or tab**, then **Sharpness** (1080p, 1440p, 4K) and
   **Smoothness** (30 or 60 fps). The screen is never recorded larger than it really is.
4. Pick a folder to save into if you like, then press **Start recording**.
5. A small floating bubble opens with your face, a timer, **Pause** and **Stop**, buttons to mark
   "Screen + me", "Me full screen" or "Screen only" as you go, and S / M / L sizes. It stays on top
   of every app and is **not** part of a whole-screen recording: only you see it.
6. To finish, press **Stop** in the bubble, or come back to Voyage Loom and press **Stop and edit**.

There is no time limit. Screen, camera and sound are saved as separate files, so you can change
the layout afterwards as often as you like.

## Edit

- The **Arrow** tool is on by default: click and drag freely and nothing changes.
- Drag across the timeline to select a range. Hold **Shift** to add more ranges, or press **I** and
  **O** to mark a start and an end at the playhead.
- Press **1**, **2** or **3** for "Screen + me", "Me full screen" or "Screen only", or **X** to cut
  the selection. You can also pick a tool first and drag where you want it.
- Drag the bubble on the preview to place it. The side panel has **Camera** (position, size, shape,
  mirror, smooth switching), **Style** (background and frame shape), **Sound** (volumes) and
  **Shortcuts**.
- **Full screen** (or **F**) shows the preview on its own.
- Every change is saved by itself. **Undo** and **Redo** are in the top bar.

New recordings fill the whole video: no background, and the frame takes the shape of your screen so
there are no bars. In **Style** you can pick a coloured background (which adds space and rounded
corners around the screen) or a fixed 16:9, 9:16 or 1:1 frame.

## Export

Press **Export video**. The dialog asks for resolution (1080p, 1440p, 4K), shape (match screen,
16:9, 9:16, 1:1), frame rate and quality, and shows the expected file size. It warns when the export
is larger than what was recorded, since that makes a bigger file but not a sharper one. The MP4 is
saved in `Exports/` (or `Exports/<folder name>/`).

## Share

Sharing is optional. Nothing is uploaded until you press **Share**, and **Stop sharing** deletes
what was uploaded; the link and its files stop working within a few seconds. Deleting a shared
recording takes its links down first. Share links are not listed anywhere, but anyone who has a link
can open it.

### For a client

Your exported video on a page you design. Export first, then press **Share → For a client**.

- Set the title, who it is from, a description, and notes. Start a note with a time like `0:45` and
  viewers can click it to jump there.
- Add a button with your own link, and a background colour or picture.
- Viewers can leave comments, which you read and delete from the Share dialog. Comments can be
  switched off.
- There is **no Download button** unless you switch it on.
- Page changes go live without uploading the video again.

Each video is uploaded as 720p, 1080p and, when the export is larger, a full-size version. Viewers
start on 1080p, the page steps down by itself on a slow connection, and anyone can switch by hand.

### For an editor

Press **Share → For an editor → Upload and create editor link**. The link opens the **full Voyage
Loom editor in the other person's browser**, with your screen, camera and sound and the edit as it
is now. They install nothing. You can add a note saying what you need done.

- Their changes are saved online as they work.
- The next time you open that recording, a bar says **Your editor made changes**. Press **Load their
  edit** to take it, or **Keep mine**. Undo brings your own edit back.
- You export the final video, from the originals, in full quality.
- The original files are in the same link, for Import into another Voyage Loom or for any other
  editing app.
- Press **Upload again** after you change the edit yourself and want them to start from it. That
  replaces what they saved.

## If someone sent you an editor link

1. Open the link on a computer (not a phone), in Chrome or another modern browser.
2. The editor opens with the recording. A note from the owner, if there is one, is at the top.
3. Edit exactly as described under [Edit](#edit). Everything is saved online as you go; the top bar
   says **Saved online**.
4. Press **Finish**, type your name so the owner knows whose edit it is, and tell them you are
   done. They load your edit and export the final video.

The online editor plays light copies of the files so it runs smoothly in a browser; the final video
is made from the originals. Exporting and client sharing stay with the owner. If two people edit the
same link at once, the last save wins. **Download the original files** in the Finish dialog gives
you the full-quality tracks if you prefer your own editing app.

## Folders and import

- Make folders (Tata, YouTube, Instagram…) with the **+** next to Folders in the sidebar. Move a
  video by dragging its card onto a folder, or with **Move** on the card. Removing a folder never
  deletes recordings.
- Each card shows how long the video is and when it was recorded, plus **Shared** or **With an
  editor** when it has a link. **Copy link** copies that link.
- **Import** brings in a recording someone shared with you: paste their editor link, or choose the
  .zip of original files. It opens in your editor with the same edit.

## Where things are

| Folder | What is in it |
| --- | --- |
| `Recordings/` | One folder per recording: screen, camera and sound as separate files, plus your edit. |
| `Exports/` | Finished MP4 files. |
| everything else | The app itself. |

Deleting a recording in the app moves its folder to the Trash, so it can be put back.
Recordings, exports and your share settings are never part of this GitHub repository.

## If something is not working

**Screen recording is switched on in System Settings, but the app still says it is not allowed.**
macOS is holding on to an old entry. In *Screen & System Audio Recording*, select Voyage Loom, press
**–** to remove it, then press **Allow screen recording** in the app and switch it on again. Or
clear the old entry from Terminal and allow it again:

```bash
tccutil reset ScreenCapture com.voyagefilmmakers.voyageloom
```

**Clicking the app icon opens another window, or brings the wrong Chrome window forward.**
Allow Voyage Loom to control Chrome: *System Settings → Privacy & Security → Automation → Voyage
Loom → Google Chrome*.

**The app does not start.** Check that Node.js is installed and that the app is still inside the
Voyage Loom folder. Details are in `.voyage-loom.log` in that folder.

**Start is greyed out.** The camera and microphone are still loading, or one has not been allowed.
Open the Setup checklist.

**The floating bubble shows up in my video.** That happens when you choose **A window or tab** and
then pick "Entire screen" in Chrome's own picker. Use **Whole screen** in Voyage Loom instead, which
always leaves the bubble out.

**A shared video stops to load.** The page switches to a lighter version by itself; viewers can also
pick 720p. For links made before this was added, press **Share → Upload again**.

**An older "raw" link only offers files.** Press **Share → For an editor → Upload again** to turn
it into an editor link.

**The Share button says share links are not set up.** This Mac is not connected to a share site
yet. See the next two sections.

## Update to the newest version

```bash
git pull
```

```bash
npm install
```

Then quit and reopen Voyage Loom. Rebuild the Mac app only if something in `native/` changed:

```bash
./scripts/build-app.sh
```

The app is signed by its name, so macOS keeps its permissions when it is rebuilt.

## Set up share links on your own account

Share links need a free [Vercel](https://vercel.com) account and its command-line tool
(`npm i -g vercel`). Do this once per account:

1. Create the site and its storage:

```bash
cd share && vercel link
```

```bash
vercel blob create-store voyage-loom-videos --access public --yes
```

2. In the Vercel project's environment variables, add `BLOB_BASE` with the store's public address
   (it looks like `https://xxxxxxxx.public.blob.vercel-storage.com`). Put the same address in the
   `/media` line of `share/vercel.json`. Check that `BLOB_READ_WRITE_TOKEN` is listed there too;
   Vercel adds it when the store is connected to the project, and comments and the online editor
   need it to save.
3. From the Voyage Loom folder, publish the site. This copies the editor into the site, then deploys it:

```bash
npm run share:deploy
```

4. In the Voyage Loom folder, create a file named `.env` with these two lines, then restart the app:

```text
SHARE_URL=https://<your-project>.vercel.app
BLOB_READ_WRITE_TOKEN=<the store's token>
```

The `.env` file is never committed. Treat the token like a password: with it, anyone can upload to
and delete from your store. Team members who should share through the same site need that file from
you privately, never in a chat that others can read or on GitHub.

Run `npm run share:deploy` again whenever the editor changes, so the online editor stays the same as
the one in the app.

## Shortcuts

| Key | Does |
| --- | --- |
| Space | Play or pause |
| Drag on the timeline | Select a range (Shift adds another) |
| I / O | Mark the start / end of a range at the playhead |
| Cmd+A | Select everything |
| V | Arrow tool: nothing changes |
| 1 / 2 / 3 | Screen + me / Me full screen / Screen only: applies to the selection, or becomes the tool you drag with |
| X | Cut: applies to the selection, or becomes the tool you drag with |
| Delete | Cut the selection, or bring it back |
| Esc | Back to the Arrow and clear the selection |
| Left / Right | Move 1 second (Shift: 5 seconds, Option: 1 frame) |
| Home / End | Jump to the start / end |
| F | Full-screen preview |
| Cmd+Z / Shift+Cmd+Z | Undo / redo |

## For developers

| Path | What it is |
| --- | --- |
| `server.mjs` | The local engine: recordings, export and share jobs, on `127.0.0.1:4747` only. |
| `public/` | The app's pages: library, recorder, editor, setup checklist. Plain JavaScript, no framework. |
| `lib/layout.mjs` | The layout and timeline maths shared by the preview, the export and the online editor. |
| `lib/render.mjs` | Turns an edit into an ffmpeg command. |
| `lib/share.mjs` | Uploads and removes shared files. |
| `native/` | The Mac app launcher, the whole-screen capture helper and the icon, in Swift. |
| `share/` | The share site: client pages, comments, the online editor and its save endpoint. |
| `scripts/build-app.sh` | Builds `Voyage Loom.app` and the capture helper. |
| `scripts/build-share.sh` | Copies the editor into `share/public/` before a deploy. |

- `npm test` checks the timeline, layout and export planning.
- `npm start` runs the engine without the Mac app; open `http://localhost:4747` in Chrome.
- Edits that arrive from the online editor pass through `strictEdit` in `lib/layout.mjs`, which
  checks every field and drops anything unknown.
