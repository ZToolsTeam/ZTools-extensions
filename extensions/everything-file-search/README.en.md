# Instant File Search

Search local files and folders by name or extension, and directly open, reveal in folder, preview, or copy them.

## Usage

- **Command**: Search for `Instant File Search` (or keywords like `file search`, `everything`) in the launcher to open.
- **Search & Filtering**: Type keywords to start searching (up to 50 results shown). When the query is empty, recently modified items in the top level of your Downloads, Desktop, and Documents folders are listed. Use the top dropdown to filter by type (Documents, Images, Videos, Audio, Archives, Code, Folders) or change sorting (Name, Size, Date Modified).
- **Shortcuts**:
  - `Enter`: Open file or folder.
  - `⌘/Ctrl+Enter`: Reveal in Finder (macOS) or File Explorer (Windows).
  - `⌘/Ctrl+K`: Open the action panel.
  - `⌘/Ctrl+Shift+Y`: Open the instant preview page inside the plugin to inspect text, code, images, or folder children (`⌘Y` also opens macOS Quick Look; not available on Windows).
  - `⌘/Ctrl+Shift+C`: Copy full path.
  - `⌘/Ctrl+Shift+N`: Copy file name.
  - `⌘/Ctrl+Shift+V`: Copy the file itself.
  - `⌘/Ctrl+Shift+H`: Compute and copy SHA-256 hash.
  - `⌘/Ctrl+Shift+Backspace`: Move to Recycle Bin (Trash on macOS; confirmation required; files only, folders are not supported).
- **Indexing Backend**: Uses macOS Spotlight index on macOS. On Windows, uses the client's built-in file indexer; if the indexer is not running, empty, or fails, search falls back to the top level of Downloads, Desktop, and Documents.
- No third-party Everything installation is required.

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- Offline only; all data stays on your device.
