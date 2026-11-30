# Batch File Renamer

Select or drag and drop files or folders to batch rename filenames by rules; preview each original and new name before executing, and undo the last rename within this window.

## Usage

- Command: Search for "Batch File Renamer" in the launcher to open.
- Import files: Click **Select File** or **Select Folder** in the top bar or action panel, or drag and drop / paste files and folders into the window. Supports appending multiple batches with path deduplication, and newly imported files are checked by default. Selecting or dropping a folder imports only direct first-level child files without entering subfolders, skipping hidden files starting with `.` and system metadata files such as `desktop.ini`, `Thumbs.db`, and `Icon\r` (up to 500 items per import).
- Choose a rule on the left: append sequence number (`_01`, Chinese numerals, Roman numerals, numbered in list order), add prefix, add today's date prefix (`YYYYMMDD_`), add suffix before extension, remove first 3 characters, strip `()`, `[]`, `【】` and their contents (while replacing spaces with underscores), replace spaces and hyphens with underscores and convert to lowercase, or convert all to lowercase. Prefix and suffix rules use the text in the search box; if the search box is empty, names are not changed and the status bar prompts for input.
- Enter `old->new` in the search box for direct find-and-replace (renames the filename only, not the extension; also matches decomposed Unicode filenames on macOS such as Japanese dakuten or accented characters). Under other rules, the search box filters filenames.
- Shortcuts & action panel: `Enter` renames checked files (prompts for confirmation first); `⌘/Ctrl+Enter` reveals the file in File Explorer (Finder on macOS); `⌘/Ctrl+K` opens the action panel to rename only the current file (without confirmation), undo the last rename, remove from list (`⌘/Ctrl+Backspace`, without deleting disk files), select/deselect all (`⌘/Ctrl+A`), or clear the list (`⌘/Ctrl+Shift+Backspace`, without deleting disk files).
- Name conflicts are detected independently per directory: if a new name collides with an existing direct child in the same folder (case-insensitive and Unicode canonical/decomposed-insensitive), if multiple files in the same folder resolve to the same name, or if a new name is invalid (Windows additionally disallows `<>"|?*`, trailing dots or spaces, and reserved names such as `CON` or `NUL`), that item is marked "Name Conflict" and skipped. Identical names in different directories do not conflict, and renaming never overwrites existing files.
- Permissions: Folders imported via **Select Folder** receive write authorization directly. Items added via **Select File**, drag-and-drop, or paste start as "Read-only Preview"; before renaming, a folder authorization dialog prompts once per parent directory, and you must select the matching original directory to execute the rename (canceling or picking a different directory keeps them in read-only preview without modifying the files).
- Undo only applies to the most recent rename performed since opening the plugin.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires client version 1.1.8.3 or later.

## Network & Data

- Works offline; data stays on your local device.
