# Browser Bookmarks

Read-only aggregation of web bookmarks across local browser profiles; search by title, pinyin, URL, or folder name to open or copy bookmarks.

## Usage

- Commands: Search bookmarks across all detected local browsers (keywords such as `bookmarks`, `browser bookmarks`, `favorites`), plus separate commands for Microsoft Edge (`edge bookmarks`), Google Chrome (`chrome bookmarks`), Mozilla Firefox (`firefox bookmarks`), and domestic browsers (`qq bookmarks`, `360 bookmarks` — 360 Safe, 360 Extreme, and QQ Browser on Windows; 360 Extreme and QQ Browser on macOS). Missing bookmarks or read failures for the chosen browser are explained individually.
- Search by title, full pinyin or initials, URL, or folder name; enter `domain:example.com` to filter by domain. Filter by browser on the right side of the search box.
- `Enter` opens the webpage, `⌘/Ctrl+Enter` copies the URL, and `⌘/Ctrl+K` also lets you copy a Markdown link or title.
- Displays 200 items at a time, with "Show More" at the bottom to load more; searching always covers all loaded bookmarks.
- Use "Refresh Bookmarks" to re-read from disk. If some sources fail to load, open "Read Details" to view the reasons; if all sources fail, previous results are retained with a notice that the list was not updated.
- Supported browsers: Chrome, Edge, Brave, Firefox, QQ Browser, 360 Extreme Browser, and 360 Safe Browser on Windows; Chrome, Edge, Brave, Firefox, Safari, QQ Browser, and 360 Extreme Browser on macOS. Reads profiles under default data directories, plus custom profiles registered in `profiles.ini` for Firefox. Bookmarks stored only in the cloud and not yet synced locally cannot be read.
- Lists HTTP / HTTPS webpages only and never executes bookmarklet scripts; URLs containing embedded usernames or passwords are not opened directly by the client and can only be copied. Firefox databases are opened in read-only mode, including unmerged WAL logs. Safari bookmarks are protected by macOS privacy permissions and require Full Disk Access for ZTools in **System Settings → Privacy & Security → Full Disk Access**; when permission is missing, "Read Details" explains why and the failure item provides "Copy Full Disk Access Settings Path" (the client only allows opening web links and cannot jump directly to System Settings). Filtering by other browsers is unaffected by Safari permissions and only reports whether that browser has bookmarks.
- Limits: up to 16 MiB per bookmark file, 1 GiB per Firefox database, and 20,000 items or 7 MiB total results; sources exceeding these limits report an explicit error and are not treated as completely loaded.

## Platforms & Requirements

- Supported: Windows (macOS version not yet available)
- Requires client version 1.1.8.5 or later.

## Network & Data

- Works offline; reads local bookmark files in read-only mode and never modifies browser favorites.
