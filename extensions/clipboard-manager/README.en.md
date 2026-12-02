# Clipboard History

Browse local clipboard history (text, images, files) recorded by the client; search, pin, edit, and paste items back into your active application.

## Usage

- Command: Search for "Clipboard History" in the launcher to open.
- Lists the most recent 100 items. The search box supports content and pinyin initials, and the top dropdown filters by type (Pinned, Color, JSON, Code, Link, File, Image, Plain Text).
- `Enter`: Paste into the active foreground application; `⌘/Ctrl+Enter`: Copy to clipboard only; `⌘/Ctrl+K`: Open the action panel.
- Common shortcuts: `⌘/Ctrl+P` pin or unpin; `⌘/Ctrl+E` edit; `⌘/Ctrl+N` create new item; `⌘/Ctrl+D` view full details; `⌘/Ctrl+B` show or hide the right detail pane; `⌘/Ctrl+O` open link or reveal file; `⌘/Ctrl+Shift+V` paste next item in sequence; `⌘/Ctrl+X` delete (requires confirmation); `⌘/Ctrl+Shift+X` clear all unpinned items.
- Clearing unpinned items (including **Clear Unpinned** in the status bar) prompts for confirmation while keeping pinned items intact.
- Suspected sensitive values (such as API keys, GitHub tokens, AWS credentials, private keys, and JWTs) are masked in the list and preview, while copying and pasting still use the original text.
- Pasting into the active application requires simulated keystrokes, so on macOS you must grant Accessibility permission to ZTools in **System Settings → Privacy & Security → Accessibility**. Without permission, items are only copied to the clipboard without auto-pasting, and a prompt guides you to System Settings.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires client version 1.1.8.3 or later.

## Network & Data

- Works offline; clipboard history stays on your local device.
