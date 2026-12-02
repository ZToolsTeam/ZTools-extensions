# WeChat Cleaner

Scan desktop WeChat caches, logs, chat videos and images, and received files, moving checked items to the Recycle Bin after confirmation; chat history databases are always excluded from cleanup.

## Usage

- Command: `WeChat Cleaner` (primary plugin command).
- Scanned locations: `Documents\xwechat_files`, `Documents\WeChat Files`, `WeChat Files` and `xwechat_files` at the root of drives `C:` through `G:`, log and cache folders under `%APPDATA%\Tencent\xwechat`, and WeChat Input Method log directories.
- Browse by category on the left: Moments & Web Cache, Mini Program Packages, Runtime Logs (`.xlog`), Crash Dumps (`.dmp`), Sticker & Resource Cache, Update Patch Cache, Chat Videos & Voice, Chat Images (`.dat`), and Received Files. Chat Videos & Voice, Chat Images, and Received Files are unchecked by default: deleting them may make videos, voice messages, and expired images in chats unviewable, and removes received files.
- Filter by WeChat account to the right of the search box.
- Up to 150 files are collected per scanned directory, and the right pane displays up to the 60 largest files; select a category on the left or search to view other files. The header checkbox checks or unchecks only the files currently displayed.
- Press `Enter` to clean up checked files (a confirmation dialog summarizes file counts and sizes by category before moving them to the Recycle Bin), `Ctrl+Enter` to reveal in File Explorer, and `Ctrl+K` to toggle selection, open with the default app, or copy the path.
- After scanning, only currently displayed files belonging to Cache, Logs, Crash Dumps, Stickers, Update Patches, or Mini Programs are checked by default; files not shown in the current view are not checked. Unrecognized files appear under "Moments & Web Cache" labeled as unrecognized purpose and are also unchecked by default. Cleanup applies to all checked files under the currently selected account filter.
- Category sizes on the left include files not currently listed, while only listed and checked files are cleaned. Files moved to the Recycle Bin still occupy disk space until the Recycle Bin is emptied.
- Post-cleanup notifications report the actual number of files moved to the Recycle Bin; if any files could not be moved (for example, locked by WeChat), the failure count and reason are shown.
- Chat history and contact databases (`.db` under `db_storage`, `MSG*.db`, `MicroMsg.db`, etc.) are shown as locked, cannot be checked, and will never be deleted.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Offline only; data is stored locally only.
