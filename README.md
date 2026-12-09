# Voyage Loom

Your own screen recorder and editor. No time limit, and every recording stays on this Mac.

## Use it

1. Double-click **Start Voyage Loom.command**. It opens in Chrome at http://localhost:4747.
2. Press **New recording** and pick your camera and microphone. The preview shows how the video
   will look: drag the bubble where you want it, set its size and shape, or switch it off.
   Choose a folder to save into if you like, then press **Start recording**.
3. Choose **Whole screen** or **A window or tab**.
   A small floating bubble opens with your face, a timer, Pause and Stop. It stays on top of every app
   and is not part of the video: only you see it.

   **Whole screen** uses a small Mac helper (`native/vl-capture.swift`, built into `bin/` on first start).
   The first time, macOS asks you to allow screen recording: in System Settings > Privacy & Security >
   Screen & System Audio Recording, turn on **Terminal**, then stop and start Voyage Loom.
   **A window or tab** uses Chrome's own picker and needs no extra permission.
4. To finish, come back to the Voyage Loom tab and press **Stop and edit** (or use Chrome's "Stop sharing" button).
5. In the editor the **Arrow** tool is on by default: click and drag freely and nothing changes.
   Drag across the timeline to select a range (hold Shift to add more ranges, or press **I** and **O**
   to mark a start and an end), then press **1**, **2** or **3** for "Screen + me", "Me full screen"
   or "Screen only", or **X** to cut it. You can also pick a tool first and drag where you want it.
6. Press **Export video** to get an MP4.

To shut it down, double-click **Stop Voyage Loom.command**.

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
