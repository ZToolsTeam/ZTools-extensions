# Plain Text & Paste Stack

Turn on listening to collect copied text. Paste items in FIFO or LIFO order, or strip formatting from clipboard text with a separate command.

## Usage

- Commands: `paste stack` (`paste queue`, `multi copy`, `sequential paste`); open directly in order: `fifo paste` (first-in, first-out) or `lifo paste` (last-in, first-out); strip formatting: `clean clipboard text` (`plain text`, `strip format`).
- When the status reads “Background Recording”, copied text continues to be recorded after the page closes. Choose “Pause Listening” to stop. On clients without background recording, listening ends when you close the page.
- Select a pending item and press `Enter` to paste into the previous input field. Press `Cmd/Ctrl+C` or `Cmd/Ctrl+Enter` to copy only. Press `Cmd/Ctrl+K` for available actions. In “Sent (Restorable)”, press `Enter` to return an item to the queue.
- When no results match, `Enter` only clears the search. With no search and an empty queue, `Enter` toggles listening and `Cmd/Ctrl+Enter` strips clipboard formatting.
- `clean clipboard text` reads text from the clipboard and writes it back with rich formatting removed while keeping the text content unchanged; reports an error if the clipboard has no text.
- In plugin-local storage, pending and sent items share a limit of 500 items or 8 MiB.
- On macOS, automatic pasting requires granting Accessibility permission to ZTools in System Settings > Privacy & Security > Accessibility; if unauthorized, pasting reports an error and the item remains in the queue.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools 1.3.1.0 or later.

## Network & Data

- Works offline; data stays strictly on your local device.
