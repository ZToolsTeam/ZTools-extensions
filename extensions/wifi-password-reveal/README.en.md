# Wi-Fi Password Viewer

View saved wireless networks on your machine, reveal passwords on demand, and generate scannable Wi-Fi connection QR codes for phones.

## Usage

- Commands: `wifi`, `wifi password`, `wlan`, `saved wifi`, `wifi qr`.
- The list initially shows only network names and encryption types without reading passwords upfront. Select a network and press `Enter` to copy its password, `⌘/Ctrl+Enter` to view the password and connection QR code, or `⌘/Ctrl+K` to copy the network name; for open and enterprise-authenticated networks, `Enter` opens details directly.
- When the system does not report the encryption type, select the encryption type matching your router settings before generating a QR code; choosing an open network skips reading a password. Enterprise-authenticated networks have no shareable password and do not generate QR codes.
- Use the filter to the right of the search box for Current Connection, Open Networks, or Enterprise Auth; when the system does not provide current connection info (newer macOS command-line interfaces typically do not return the current network), the "Current Connection" badge and filter are hidden.
- When reading fails, authorization is canceled, or the system provides no password, the UI shows the actual reason without displaying placeholder data.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools client 1.1.8.5 or later.
- macOS: Reads saved network passwords from the system Keychain, triggering a system authorization prompt when reading a password. macOS does not expose encryption types for saved networks, so you must select one manually before generating a QR code.
- Windows: Reads saved networks using the system's built-in wireless profile export capability; revealing plaintext passwords may require running the client as Administrator. Behavior may vary across system languages, code pages, and wireless adapters; when current connection status cannot be determined, the "Current Connection" badge is omitted.
- Windows implementation is pending verification on a physical machine.

## Network & Data

- The plugin makes no network requests; retrieved passwords are only displayed in the UI or copied to the clipboard at your action, and are never saved.
