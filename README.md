# Voyage Loom

Your own screen recorder and editor. No time limit, and every recording stays on this Mac.

## Use it

1. Open **Voyage Loom.app** (in this folder; drag it to the Dock once). It starts everything itself and
   opens Voyage Loom in its own window. Clicking the icon again shows that window instead of opening
   another (the first time, macOS asks whether Voyage Loom may control Google Chrome: allow it, that
   is how the window is brought to the front). Quit it from the Dock like any app.
   If the app is missing, build it with `./scripts/build-app.sh` (needs Xcode), or double-click
   **Start Voyage Loom.command** as a fallback.
2. Press **New recording** and pick your camera and microphone. The preview shows how the video
   will look: drag the bubble where you want it, set its size and shape, or switch it off.
   Choose a folder to save into if you like, then press **Start recording**.
3. Choose **Whole screen** or **A window or tab**.
   A small floating bubble opens with your face, a timer, Pause and Stop. It stays on top of every app
   and is not part of the video: only you see it.

   **Whole screen** uses a small Mac helper (`native/vl-capture.swift`, built into `bin/` on first start).
   The first time, macOS asks you to allow screen recording: the Setup checklist has a button for it
   and names the switch to turn on (**Voyage Loom**, or **Terminal** if you used the fallback launcher).
   **A window or tab** uses Chrome's own picker and needs no extra permission.
4. To finish, come back to the Voyage Loom tab and press **Stop and edit** (or use Chrome's "Stop sharing" button).
5. In the editor the **Arrow** tool is on by default: click and drag freely and nothing changes.
   Drag across the timeline to select a range (hold Shift to add more ranges, or press **I** and **O**
   to mark a start and an end), then press **1**, **2** or **3** for "Screen + me", "Me full screen"
   or "Screen only", or **X** to cut it. You can also pick a tool first and drag where you want it.
6. Press **Export video** to get an MP4. **Full screen** (or F) shows the preview on its own.
7. Press **Share** to upload the exported video and get a link (see Share links below).

To shut it down, quit Voyage Loom from the Dock (or double-click **Stop Voyage Loom.command** if you used the fallback launcher).

## First-time setup

Open **Setup checklist** in the sidebar. It shows what still needs allowing (camera, microphone,
screen recording) with a button for each. The New recording screen shows the same reminders until
everything is allowed.

## Share links

Sharing is optional and nothing is uploaded until you press **Share**. There are two kinds:

- **For a client:** your exported video on a page you design. Set the title, who it is from, a
  description, notes (start a line with a time like `0:45` and viewers can click it), a button with
  your own link, and a background colour or picture. Viewers can leave comments, which you can read and
  delete from the Share dialog. There is no Download button unless you switch it on. Page changes go
  live without uploading the video again.
- **For an editor:** a link that opens this full editor in the other person's browser, with your
  screen, camera and sound and the edit as it is now. Nothing to install. What they change is saved
  online; the next time you open the recording you see "Your editor made changes" and can load their
  edit, then export the final video from the originals. The original files are in the same link too:
  **Import** in another Voyage Loom, or download the zip for any other editor.

Videos go to a Vercel Blob store and play from a small site (the `share/` folder) at links that are
not listed anywhere. Each client video is uploaded as 720p, 1080p and (when the export is larger) a
full-size version. Viewers start on 1080p, the page steps down by itself on a slow connection, and
anyone can switch by hand. Playback goes through the site's own address (`/media/...`), which reaches
viewers much faster than the storage address. **Stop sharing** deletes what was uploaded, and deleting a
shared recording takes its links down first.

To connect a fresh copy of this app to your own Vercel account:

1. `cd share && vercel link` and create a project, then `vercel blob create-store <name> --access public --yes`.
2. Add `BLOB_BASE` (the store's public address) to the project's environment variables, put the same
   address in the `/media` line of `share/vercel.json`, and run `npm run share:deploy` from the app
   folder (it copies the editor into the share site, then deploys it).
3. In the app folder, create a file named `.env` with `SHARE_URL=https://<your-project>.vercel.app` and
   `BLOB_READ_WRITE_TOKEN=<the store's token>`. This file is never committed.

## Tests

`npm test` checks the timeline, layout and export planning.

## Quality

- **When recording:** Sharpness (1080p, 1440p or 4K) and Smoothness (30 or 60 fps). The screen is never
  recorded larger than it really is, so on a 3024 × 1964 MacBook display "4K" records every pixel.
- **When exporting:** the Export dialog asks for resolution (1080p, 1440p, 4K), shape (match screen, 16:9,
  9:16, 1:1), frame rate and quality, and shows the expected file size. It warns when the export is larger
  than what was recorded, since that makes a bigger file but not a sharper one.

## Frame and background

New recordings fill the whole video: no background, and the frame takes the shape of your screen so
there are no bars. In the editor's **Style** tab you can pick a coloured background (which adds space
and rounded corners around the screen) or a fixed 16:9, 9:16 or 1:1 frame.

## Folders

Make folders (Tata, YouTube, Instagram…) with the **+** next to Folders in the sidebar. Move a video
by dragging its card onto a folder, or with the **Move** button on the card. Removing a folder never
deletes recordings. Exports from a folder are saved in `Exports/<folder name>/`.

## Where things are

| Folder | What is in it |
| --- | --- |
| `Recordings/` | One folder per recording: screen, camera and sound as separate files, plus your edit. |
| `Exports/` | Finished MP4 files. |
| everything else | The app itself. |

Deleting a recording in the app moves its folder to the Trash, so it can be put back.

## Editor shortcuts

| Key | Does |
| --- | --- |
| Space | Play or pause |
| Drag on the timeline | Select a range (Shift adds another) |
| I / O | Mark the start / end of a range at the playhead |
| V | Arrow tool: nothing changes |
| 1 / 2 / 3 | Screen + me / Me full screen / Screen only: applies to the selection, or becomes the tool you drag with |
| X | Cut: applies to the selection, or becomes the tool you drag with |
| Delete | Cut the selection, or bring it back |
| Esc | Back to the Arrow and clear the selection |
| Left / Right | Move 1 second (Shift: 5 seconds, Option: 1 frame) |
| Cmd+Z / Shift+Cmd+Z | Undo / redo |
