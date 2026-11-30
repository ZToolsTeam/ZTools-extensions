# System Boost & Startup

List top memory-consuming processes, startup items in the Windows Startup folders, and files in the temp folder; confirm checked items to terminate processes or move startup shortcuts and temporary files to the Recycle Bin.

## Usage

- Command: Search for "System Boost & Startup" in the launcher to open.
- The list includes: the top 30 processes by memory usage; items in the current user and all-users Startup folders; running processes whose names match common auto-start applications (such as OneDrive, Steam, and WeChat); and the first 15 files in the temporary folder (`%TEMP%`).
- Processes labeled "Auto-start Resident" are matched solely by process name or path; the plugin does not read Registry, Task Scheduler, or Windows Service startup entries and cannot disable those startup items. Ending such a process only affects the current session and does not prevent it from starting on future boots.
- No items are checked by default after scanning; you must check items manually. If parts of the scan fail (e.g., process list or memory usage), the top status bar displays the reason.
- `Enter`: Opens a confirmation dialog showing how many processes will be terminated and how many files will be moved; after confirmation, only checked items are processed (Startup folder items and temporary files are moved to the Recycle Bin, while processes are force-terminated and unsaved data inside them will be lost). Nothing happens if nothing is checked; failed items report their reason individually without falling back to other items.
- `Ctrl+Enter`: Reveals the item in File Explorer (for processes whose path cannot be read, this action is omitted and `Ctrl+Enter` instead prompts to end the process, also requiring confirmation); `Ctrl+K`: Opens the action panel to terminate an individual process (with confirmation).
- Protected processes (such as `System`, `csrss`, `lsass`, `svchost`, `wininit`, `explorer`, `dwm`, `ZTools`, processes flagged as system processes by the client, and processes under `C:\Windows`) cannot be checked or terminated (including under "Auto-start Resident"). Items in the common Startup folder (under `C:\ProgramData`) apply to all users and cannot be removed by the plugin.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Works offline; data stays on your local device.
