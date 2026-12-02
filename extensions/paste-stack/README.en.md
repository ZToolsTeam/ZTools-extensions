# Plain Text & Paste Stack

Collect multiple consecutive text copies made while the Paste Stack page is open into a FIFO or LIFO queue, and select an item to paste it back into your previous input field; also includes a command to strip rich formatting from clipboard text into plain text.

## Usage

- Commands: `paste stack` (`paste queue`, `multi copy`, `sequential paste`); open directly in order: `fifo paste` (first-in, first-out) or `lifo paste` (last-in, first-out); strip formatting: `clean clipboard text` (`plain text`, `strip format`).
- Monitors the clipboard only while the Paste Stack page is open and records text only; consecutive copies identical to the last queued item are not duplicated. Pause/resume capture or clear the queue from the top bar.
- Press `Enter` on an item to paste it into the previous input field and move it to "Sent" (switch the top dropdown to "Sent (Restorable)" to restore items to the queue); `Cmd/Ctrl+Enter` copies the item only; `Cmd/Ctrl+K` lets you move items up, move down, or remove them.
- `clean clipboard text` reads text from the clipboard and writes it back with rich formatting removed while keeping the text content unchanged; reports an error if the clipboard has no text.
- Holds up to 500 items (or 8 MiB) combined across pending and sent items.
- On macOS, automatic pasting requires granting Accessibility permission to ZTools in System Settings > Privacy & Security > Accessibility; if unauthorized, pasting reports an error and the item remains in the queue.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools 1.1.8.3 or later.

## Network & Data

- Works offline; data stays strictly on your local device.
