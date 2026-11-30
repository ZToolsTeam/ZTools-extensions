# QR Code

Generate QR codes in real time from URLs or text, create Wi-Fi connection QR codes, copy QR code images, or save as PNG.

## Usage

- Commands: `qr` (`qrcode`, `qr code`, `generate qr`, `url to qr`) and `wifi qr` (`wifi qrcode`, `share wifi`, which opens the Wi-Fi form directly).
- Type content into the input box to preview the QR code on the right along with content type, byte length, and QR version; use the dropdown next to the search box to choose error correction level (Low 7% / Medium 15% / Quartile 25% / High 30%). If content exceeds capacity, a prompt suggests shortening the text or lowering the error correction level.
- `Enter` copies the QR code image (and saves it to history), `Cmd/Ctrl+Enter` saves to history only, and `Cmd/Ctrl+K` opens the action panel (Save as PNG, Generate from Clipboard, Create Wi-Fi QR Code). On a history entry, `Enter` copies the image and `Cmd/Ctrl+Enter` copies the text content.
- In the Wi-Fi form, enter the network SSID, password, encryption type (`WPA/WPA2/WPA3`, `WEP`, or `None`), and whether the network is hidden, then press `Cmd/Ctrl+Enter` to generate and save (uses Medium error correction). WPA passwords must be 8–63 characters (or 64 hex characters), and WEP passwords must be 5 or 13 characters (or 10 or 26 hex characters); invalid passwords will not generate a code.
- History keeps up to 100 entries, supporting favorites, copying content text, saving as PNG, and deleting; single-item deletion has no confirmation, while clearing all history asks for confirmation and also clears favorited entries.

## Platforms & Requirements

- Supported: Windows, macOS
- Built into ZTools; no separate installation required.

## Network & Data

- Works offline; data stays strictly on your local device. Generation history (including passwords stored in Wi-Fi QR codes) is saved in plugin storage.
