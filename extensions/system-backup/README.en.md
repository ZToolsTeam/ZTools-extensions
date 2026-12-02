# Config Snapshot Backup

Package Hosts, SSH configs, Git and npm global configs, PowerShell 7 profile scripts, Windows Terminal settings, and VS Code settings into local ZIP snapshots.

## Usage

- On open, only config files that exist on your machine are listed, all checked by default; `PATH` environment variables and SSH private keys are excluded. Press `Enter` in the config list on the right to toggle selection, then click "Create Snapshot" in the top bar (or run it from the action panel) to package the checked configs.
- Snapshots are saved under `ZToolsBackups` in your Documents folder. Each config source is placed in its own subfolder so identically named `settings.json` files can be saved together. A source manifest inside the archive records original paths and entry locations.
- If any file cannot be read, the result displays the actual number of backed-up items and individual failure reasons. Partially completed archives are retained; if all files fail, no snapshot is created.
- Select a historical snapshot and press `Enter` to extract it, use "Extract Latest Snapshot", or delete a snapshot from the action panel (moved to the Recycle Bin after confirmation). The latest snapshot is determined by actual file modification time.
- Every extraction creates a new output folder, displays its full path, and provides an "Open Extracted Folder" action. Extraction never overwrites original config files; retrieve files from the output folder as needed. Older archives containing duplicate file entries report an explicit error while keeping already extracted files for inspection.
- Press `Ctrl+Enter` to reveal the selected file in File Explorer, and `Ctrl+K` to open the action panel.

## Platforms & Data

Windows only. Completely offline; configuration contents and source paths are written only to local archives.
