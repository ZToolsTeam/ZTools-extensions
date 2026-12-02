# Network Adapter Manager

Inspect IPv4 addresses, subnet masks, MAC addresses, gateways, DNS servers, and connection status for local network adapters, flush the DNS cache, or set an adapter's DNS to `223.5.5.5` and restore automatic (DHCP) DNS.

## Usage

- Command: `Network Adapter Manager` (main plugin command).
- Filter on the right of the search bar by All, Physical Adapters, Virtual & Loopback Adapters, or Connected Only; search by adapter name, IP, MAC, or DNS.
- When both IPv4 and MAC addresses are present, `Enter` copies the IPv4 address and `Ctrl+Enter` copies the MAC address; if either is missing, its copy action is omitted and subsequent actions shift up. `Ctrl+C` copies a single-line summary, `Ctrl+Shift+C` copies the full configuration JSON, and `Ctrl+K` opens the action panel.
- `Ctrl+P` sets the selected adapter's DNS to `223.5.5.5` (Alibaba Public DNS, replacing existing DNS); `Ctrl+Shift+D` restores automatic DNS acquisition. No secondary DNS is configured; these two actions are omitted for loopback adapters.
- Changing DNS settings requires running ZTools as Administrator, otherwise the operation fails with an error.
- Click "Flush DNS Cache" at the top to clear the local DNS resolver cache, or "Refresh Adapters" to reload adapter information.
- Adapter read failures display the error reason; unavailable MAC addresses or subnet masks are shown as "Unrecognized".

## Platforms & Requirements

- Supported: Windows only
- Windows implementation is pending real-device verification.

## Network & Data

- Works offline; data stays strictly on your local device.
- After setting DNS to `223.5.5.5`, domain resolution requests on that adapter are sent to Alibaba Public DNS.
