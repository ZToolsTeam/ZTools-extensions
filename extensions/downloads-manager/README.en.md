# Downloads Manager

Aggregate files from your system download folder, automatically detected cloud drive, downloader, and chat app received folders, as well as custom folders you add. Supports filtering, opening, revealing in your file manager, copying, and moving items to the Recycle Bin (Trash on macOS).

## Usage

- **Commands**: Downloads Manager (keywords such as `downloads`, `dl`, `downloads manager`), cloud downloads (`netdisk`, `cloud downloads`), chat received files (`chat files`, `wechat files`, `received files`), and clean installers (`clean installers`, `installers`). Opening the last three pre-filters for cloud drives & downloaders, chat received folders, and installer packages respectively.
- **Grouping & Filtering**: Items are grouped into Today, Last 7 Days, and Earlier (or sorted by size descending when filtering installers). Use the dropdown next to the search box to filter by source (Chat Apps, Cloud Drives & Downloaders, Browser & System Downloads, Custom Folders) or file type.
- **Shortcuts**:
  - `Enter`: Open the file (in the "Clean Installers" command, `Enter` moves the item to Recycle Bin / Trash after confirmation to prevent accidental execution).
  - `⌘/Ctrl+Enter`: Reveal in file manager.
  - `⌘/Ctrl+Shift+C`: Copy the file itself.
  - `⌘/Ctrl+P`: Pin / protect the item from cleanup.
  - `⌘/Ctrl+Backspace`: Move to Recycle Bin / Trash (confirmation required).
  - `⌘/Ctrl+R`: Refresh the list.
  - `⌘/Ctrl+K`: Open the action panel.
- **Custom Folders**: Folders that are not automatically detected can be added via the system folder picker under "Manage Download Folders" in the action panel. Removing a folder entry does not delete any files.
- **Scanning & Limits**: Folders are scanned once when the plugin opens; refresh after folder contents change. Each folder (including subfolders) lists up to the 100 most recently modified files. When this limit is exceeded or scanning is incomplete, the summary notes that only partial results are shown. Hidden files and files inside macOS app bundles or incomplete `.download` packages are excluded. Folders that fail to read are listed separately; in that case, the list should not be treated as complete.
- **Batch Cleanup (Action Panel)**: Clean installer packages in the current list, or files older than 30 days and at least 100 MB. Only unprotected items in the current filtered results are processed, and all target paths are listed for confirmation before execution. Files with unknown modification times are excluded from age-based cleanup. Closing the plugin stops any pending recycle requests.
- **Recycling Behavior**: Moving files to the system Recycle Bin (Trash on macOS) does not immediately free disk space. Only items confirmed to have been moved are removed from the list; failed items stay in the list with an error notice.

## Platforms & Requirements

- Supported: Windows, macOS
- Automatic discovery of WeChat, QQ, WeCom, DingTalk, Lark received folders and IDM subfolders is supported on Windows only. On macOS, these apps store files in sandboxed containers that require extra system permissions and vary by app version, so they are not auto-detected; check the file save path in your chat app settings and add it as a custom folder.
- Built into the client; no separate installation required.

## Network & Data

- Offline only; all data stays on your device. Pinned protections and custom folder settings are saved in plugin storage, and any save failure is reported rather than shown as succeeded.
