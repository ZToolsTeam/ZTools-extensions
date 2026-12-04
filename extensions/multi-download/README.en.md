# Multi-Thread Downloader

Download `http://` and `https://` files with multiple concurrent connections via the client's built-in `download.transfer` capability. Supports 1–16 connections, speed limits, resumable transfers, optional SHA-256 verification, pause/resume/cancel controls, and local download history.

## Usage

- **Start a Download**: Enter or paste an `http://` or `https://` direct download URL (a valid URL on the clipboard is automatically loaded on open), configure concurrent connections (`16 / 8 / 4 / 1`), speed limit (Unlimited / 2 / 5 / 10 / 20 MB/s), overwrite behavior, and an optional 64-character hex SHA-256 checksum, then start downloading.
- **Task Controls & Resume**: Displays real-time progress, speed, and status with **Pause**, **Resume**, and **Cancel** actions for queued or active tasks. Cross-restart resumable downloads are supported when the client provides the `resumable-persist` extension.
- **Output Folder & History**: Defaults to your system Downloads folder and allows selecting a custom destination (protected system directories are blocked). Keeps up to 100 recent history entries locally with actions to open the file, reveal in file manager, open the output folder, re-download with current settings, copy the URL, or remove/clear history entries (without deleting files on disk).
- **Shortcuts**: `Ctrl+O` choose output directory, `Ctrl+R` refresh task status and clipboard, `Ctrl+K` open the action panel.
- **Protocol Scope**: Only `http://` and `https://` URLs are supported. **FTP (`ftp:`) and magnet links (`magnet:`) are not supported.**

## Platforms & Requirements

- Supported: Windows, macOS (requires ZTools client `>= 1.3.0.0`).
- Uses the client's built-in transfer engine—no separate `aria2` installation or daemon is required.

## Network & Data

- Network requests are made solely to the `http://` / `https://` URLs you enter or paste; no personal data is uploaded.
- Output folder preferences and download history are stored locally in `LocalStorage`.
