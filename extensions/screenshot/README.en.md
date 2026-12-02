# Screenshot History

Browse local screenshot directories to paste back, copy, reveal in folder, pin, and batch clean up screenshots; you can also capture all screens immediately.

## Usage

- Command: `Screenshot History`.
- Screenshot sources: macOS scans the system-configured screenshot location, screenshot-named files on the Desktop, `Pictures/Screenshots`, and files tagged as screenshots by Spotlight; Windows scans `Pictures\Screenshots`, OneDrive's `Pictures\Screenshots`, and image files under `Pictures`. Pinned items appear first, and the rest are sorted by modification time from newest to oldest.
- Capture now: Captures all displays (automatically hiding the ZTools window beforehand). The PNG file is saved in the ZTools cache directory and appears in the list only for the current session; you can choose in the workbench whether to copy it to the clipboard after capture.
- Press `Enter` to paste back into the active window, `⌘/Ctrl+Enter` to copy the image, and `⌘/Ctrl+K` to open the action panel (copy path, reveal in folder, open, pin, delete, etc.). When automatic paste is unavailable, it copies the image instead and prompts you to paste manually; on macOS, automatic paste requires granting ZTools Accessibility permission in System Settings.
- If copying, pasting, opening, or revealing reports an unauthorized path, select "Grant Access to Screenshot Folder" in the action panel, choose the folder containing the screenshots, and try again.
- Single-item deletion runs without confirmation: scanned screenshots are moved to Trash / Recycle Bin, while images captured in the current session via Capture Now are deleted directly. Batch cleanup affects only checked and unpinned screenshots in the current list and asks for confirmation before running.
- Region selection, annotation, and floating pin windows are not provided.

## Platforms & Requirements

- Supported: Windows, macOS
- Optical Character Recognition (OCR) is available only on Windows; other platforms do not display the recognition entry.

## Network & Data

- Offline only; all data is stored locally.
