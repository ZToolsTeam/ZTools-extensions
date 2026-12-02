# System Cleaner

Scan temporary folders, browser caches, developer caches, and crash dumps, then move checked files to the Recycle Bin or empty the Recycle Bin.

## Usage

- Command: Search for "System Cleaner" in the launcher to open.
- Scan locations: User temp folder (`%TEMP%`; `C:\Windows\Temp` is a system directory that the client does not allow plugins to clean, so it is not scanned); File Explorer thumbnail and icon caches; Edge and Chrome web, script, and GPU caches (excluding cookies and saved passwords); npm and pip caches; VS Code caches and logs; application crash dumps and Windows Error Reporting; D3DSCache and SquirrelTemp; WPS Office backup folder; and installers/archives in the Downloads folder (`exe`, `msi`, `msix`, `zip`, `7z`, `rar`, `iso`).
- Non-empty "Safe Cache" categories are checked by default; the WPS Office backup folder (which may contain document backups), npm/pip caches, and installers in Downloads are unchecked by default. Use the top dropdown to filter by safety level, or filter by category on the left or switch to "Sample File Details" to check individual files.
- `Enter`: Clean checked files within the current filter after confirming the summary dialog showing file counts and sizes per category; `Ctrl+Enter`: Reveal in File Explorer; `Ctrl+K`: Open the action panel to empty the Recycle Bin or copy paths.
- Only the 25 largest files found per category are collected as samples, and the list indicates the cleanable sample count and size. Cleaning moves only the checked sample files to the Recycle Bin rather than deleting entire folders, so actual reclaimed disk space is typically smaller than the total folder usage shown. Files remain on disk while in the Recycle Bin until you empty it.
- Emptying the Recycle Bin requires confirmation and permanently deletes everything inside (including files deleted earlier elsewhere) without undo; if emptying fails, the reason is shown.
- Files currently in use or lacking permissions fail to move; whenever any files fail, the summary reports the failure count and reasons. If the user home directory cannot be read, a scan failure is reported.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Works offline; data stays on your local device.
