# Video Downloader

Parse and download public video URLs you are authorized to access via the ZTools client's `download.stream` capability. Supports quality and audio track selection, audio-only export (`MP3 / FLAC / M4A`), container merging (`MP4 / MKV / WebM`), speed limiting, task cancellation, and local download history management.

## Features & Usage

- **Workbench Interface (Standard Layout 3)**:
  - **Top Bar Input & Mode Switcher**: Enter or paste a public `http://` / `https://` video URL or a 12-character Bilibili `BV` ID in the search bar (valid clipboard URLs are loaded automatically on open); enter plain keywords to filter download history on the right. Use the top-bar dropdown to switch output modes (Video `MP4` / `MKV` / `WebM` or Audio-only `MP3` / `FLAC` / `M4A`). Contextual top-bar buttons provide **Parse URL**, **Start Download**, **Download Component**, **Cancel Task**, and **Choose Folder**.
  - **Left Parse & Download Parameter Workbench**: Choose from parsed video/audio tracks (or keep automatic best quality), configure the output container or audio format, set a speed limit (Unlimited / 2 / 5 / 10 / 20 MB/s) and overwrite toggle, and preview the thumbnail, title, author, duration, track count, and engine status.
  - **Right Active Task & Download History**: Pins the active download with live percentage progress and instant cancellation; completed items are recorded in local history (up to 100 entries) with actions to open the file, reveal in file manager, copy the original URL, remove a single entry, or clear history (records only—files on disk are untouched).
- **Shortcuts**:
  - `Ctrl+O`: Choose the default save directory (persisted locally).
  - `Ctrl+R`: Re-read a public video URL from the clipboard.
  - `Ctrl+K`: Open the action panel to parse, download, cancel, open the save folder, or manage history.

## Platforms & Requirements

- Supported: Windows only (requires ZTools client `>= 1.3.0.0` with `download.stream` capability).
- If the streaming download component is not yet prepared on first use, click the one-step preparation button as prompted before parsing or downloading.

## Permissions & Network Data

- `network`: Used solely to fetch media metadata and stream downloads for the public URLs you enter or copy; no personal data is uploaded or sent to unrelated hosts.
- `dialog`: Opens the native folder picker so you can choose where videos and audio files are saved.
- `clipboard`: Reads a public video URL from the clipboard on open or manual refresh, and copies original URLs from history entries.
- `shell`: Opens downloaded files in the system default player or reveals files and the save folder in File Explorer.
- Download history and save-directory preferences are stored locally in `LocalStorage` and never synced to third parties.
