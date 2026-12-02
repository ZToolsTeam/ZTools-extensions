# Quicklinks & Web Groups

Save frequently used URLs and search links to launch directly from the search box using "alias + keyword", or open an entire group of web pages at once.

## Usage

- Commands: `quicklinks` (`web links`, `shortcuts`, `wk`); search links only: `multi search` (`search engines`, `quick search`); URL groups only: `open url group` (`workflow tabs`, `batch urls`); create new: `add quicklink` (`new quicklink`, `create url group`).
- URLs can include a `{query}` placeholder. Type "alias + space + keyword" (such as `gh react`) in the search box and press `Enter` to substitute the keyword and open the URL; omitting the keyword opens the site's home page.
- Select an item and press `Enter` to open in your system default browser (URL groups open each URL in sequence and report how many opened if any fail midway), `Cmd/Ctrl+Enter` to edit, `Cmd/Ctrl+Backspace` to delete (requires confirmation), or `Cmd/Ctrl+K` to copy the URL template (search links copy the template with `{query}`, while URL groups copy all URLs in the group).
- Pre-populated on fresh install with GitHub, Zhihu, Bilibili, Google, Xiaohongshu Search, DeepSeek, and a sample URL group (existing saved data is untouched). Click "New Quicklink" at the top to choose a single link or URL group; enter one URL per line for URL groups when creating or editing.
- Aliases cannot contain spaces and must be unique across all entries.
- Clicking "Reset Default Presets" at the top replaces all saved links with the default preset list after confirmation.
- Accepts only `http(s)` URLs or domains with valid hostnames; `javascript:` URLs and URLs containing embedded credentials are rejected.

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- The plugin makes no network requests of its own and only hands URLs off to your system default browser; quicklinks are saved strictly on your local device.
