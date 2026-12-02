# Folder Sync

Compare regular file contents between two folders and copy differences to the other side; before overwriting or moving files to Trash (macOS mirror mode only), save and verify backups of the original files.

## Usage

- **Commands**: `folder sync`, `directory sync`, `incremental backup`, `compare folders`.
- **Workflow**: Click "Select Folders" at the top to pick the source and target folders in turn (they cannot be identical or nested inside one another), choose a sync mode on the left, and click "Re-compare". The right pane lists files to add, overwrite, move to Trash (mirror mode), and conflicts.
- **Sync Modes**:
  - **One-way Incremental**: Copies new and changed files from source to target.
  - **Two-way Merge**: Copies files unique to each side to the other; when a file exists on both sides with different contents, direction is chosen by modification time (if timestamps differ by 2 seconds or less, it is marked as a conflict).
  - **Mirror (macOS only)**: Also moves files unique to the target folder to Trash (not shown on Windows).
- **Shortcuts**: `Space` checks/unchecks a file, `Enter` executes checked items, and `⌘/Ctrl+Enter` reveals the file in the file manager. Files to be moved to Trash must be checked manually. Conflicting files cannot be executed and must be resolved manually before re-comparing.
- **Default Ignores**: `.git`, `node_modules`, `.DS_Store`, and `Thumbs.db` are ignored by default and can be toggled off on the left.
- **Safety Checks**: Both sides are re-scanned before execution. Any file changes since comparison, symlinks, read errors, or backup failures stop the run and report both completed and remaining counts; completed writes are not automatically rolled back, and original files can be restored from backups.
- **Backups**: Backups are saved under `.ztools-sync-backups/<run-id>/` in the root of the modified folder: `backup/` holds copies of original files from comparison time, `original/` holds original files moved out during execution, and `incoming/` holds content not yet written. After execution, you can open the backup folder from the action panel and follow the recovery instructions file (`恢复说明.txt`) to copy files back to the same relative paths. Backups are not cleaned up automatically, and `.ztools-sync-backups` at the root is excluded from sync.
- **Limits**: Syncs regular files only and does not replicate empty folders. Maximum single file size is 2 GiB, and each side scans at most 5,000 items and 48 directory levels.

## Platforms & Requirements

- Supported: Windows, macOS (Mirror mode is macOS only)
- Requires client version 1.1.8.5 or later.
- Requires the client's safe file access component; if missing, an unavailable-component notice is shown.

## Network & Data

- Offline only; all data stays on your device.
