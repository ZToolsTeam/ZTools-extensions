# Software Uninstaller

List installed applications registered by the system and launch their built-in uninstallers, plus view AppData directory disk usage in read-only mode.

## Usage

- Commands: `uninstall` (also `software manager`, `remove apps`, `installed apps`) and `large apps` (also `big software`, `app disk usage`). Both commands open the same view, sorted by registered disk usage from largest to smallest.
- The left sidebar groups apps into 8 categories by name (unmatched items go under "Other"), and the top dropdown filters by installation drive letter. Disk usage comes from estimated sizes registered by each application and may be missing or inaccurate; unregistered version, publisher, size, and install location values are shown as Unknown.
- If the system-registered software list cannot be read, the status bar shows the failure reason instead of guessing installed applications by other means.
- Select an application and press `Enter` to uninstall: the confirmation dialog displays the uninstall command to run, and confirming launches the application's built-in uninstaller ("Uninstaller launched" indicates only that it was started; actual completion depends on the uninstaller wizard). Press `Ctrl+Enter` to locate the installation folder in File Explorer (not available when no install directory is registered). `Ctrl+K` includes launching the app, copying the uninstall command line, and more.
- Some core system components cannot be uninstalled; an additional warning is displayed before uninstalling system runtimes.
- "AppData Folders" on the left: read-only listing of the top 12 folders by size under `%APPDATA%` and `%LOCALAPPDATA%`, roughly matched by folder name against installed application names and labeled as "similar name" or "no matching installed app" (matching may be imprecise). Deletion is not provided here; press `Enter` to locate the folder in File Explorer or `Ctrl+Enter` to copy the folder path.

## Platforms & Requirements

- Supported: Windows only
- Windows implementation is pending verification on a physical machine.

## Network & Data

- Offline only; no data is saved.
