# QQ / TIM Cleaner

Scan local cache directories of desktop QQ and TIM, list files grouped by logs, images, videos, voice messages, received files, and more, and move checked items to the Recycle Bin; chat history databases cannot be checked.

## Usage

- Command: `QQ / TIM Cleaner`.
- Scan locations: `Tencent Files` under Documents (and at the root of drives `C:` through `G:`), `Users`, `Logs`, `QQ`, `TIM`, and `QQTempSys` under `%APPDATA%\Tencent`, `%APPDATA%\QQ`, and `MiniBrowser`, `QQGuild`, and `Misc` under `%LOCALAPPDATA%\Tencent`.
- Summarized on the left into 12 cleanup groups plus a protected chat-database section, with a top dropdown to filter by QQ account number; files appear on the right and can be checked individually or all at once.
- After scanning, only visible files belonging to Logs, Account Runtime Cache, System Core Cache, Built-in Browser & Mini-Programs, Avatar Cache, and Received Sticker Cache are checked by default; hidden files are not checked, and files with unrecognized purposes (listed under "Account Runtime Cache" and labeled "Unrecognized Purpose") are left unchecked by default. Chat images, videos, voice messages (which may no longer be viewable in chat after cleaning), favorite stickers, received files, and login session data are unchecked by default. "Received Files" may contain documents you need—review carefully before checking.
- With a file selected, press `Enter` to clean checked items—the confirmation dialog lists file counts and sizes by group before moving them to the Recycle Bin; `Ctrl+Enter` reveals in File Explorer; `Ctrl+K` lets you check/uncheck, open with the default app, or copy the path.
- After cleanup, the notice reports the exact number of files moved to the Recycle Bin; if any files could not be recycled (for example, locked by QQ), the failure count and reason are shown without falling back to permanent deletion. Recycled files still occupy disk space until you empty the Recycle Bin.
- Reads up to 140 files per scanned directory, and some left-hand group totals also include unread files; the right list displays up to 60 items sorted from largest to smallest—select a left-hand group or search to view others. The header checkbox checks or unchecks only currently displayed files. Cleanup applies to all checked files under the active QQ account filter; check the top status bar for the total checked count.
- Chat history and account databases such as `Msg3.0.db`, `nt_msg.db`, `Registry.db`, `Info.db`, as well as files inside `nt_db`, cannot be checked and will never be deleted.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Works offline; no data is saved.
