# Disk Space Analyzer

Display capacity and used space for each disk partition, locate large files across common folders and partitions, browse by file type, extension, or directory, and move files to the Recycle Bin / Trash.

## Usage

- Command: Search for "Disk Space Analyzer" in the launcher to open.
- Scans the root of each partition as well as Downloads, Documents, Desktop, Videos (Movies on macOS), and the system temp folder (plus `~/Library/Caches` on macOS; scanning the temp folder requires the client's common-directories API and is skipped on older clients), collecting up to the 100 largest files per location. When a scan hits the entry cap, the large files list is marked "Sampled" and does not represent all files on disk. If an individual location fails to read (for example, denied access to Documents/Desktop/Downloads on macOS or an unreadable external volume), remaining locations still display and failed locations with reasons are listed under "Unscanned Directories" on the left; only when all locations fail is the scan marked failed with the reason in the status bar.
- Filter by partition, 10 file categories, and hotspot folders on the left; the large files list on the right is sorted by size descending and supports checkboxes.
- `Enter`: Move the selected file to the Recycle Bin / Trash (requires confirmation); `⌘/Ctrl+Enter`: Reveal in File Explorer (Finder on macOS); `⌘/Ctrl+K`: Open the action panel to open with the default app, filter to the same extension, batch clean checked files, or copy the path.
- Files inside system directories and protected packages (such as Applications, Photos / iMovie / Final Cut libraries, and virtual machines) cannot be checked or removed; pressing `Enter` reveals them instead.
- Files are only moved to the Recycle Bin / Trash and can be restored; files in use or lacking permissions report a removal failure.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires client version 1.1.8.3 or later. "Open this partition in Explorer / Finder" requires a client newer than 1.1.8.6; older clients prompt to upgrade while all other features continue working.

## Network & Data

- Works offline; data stays on your local device.
