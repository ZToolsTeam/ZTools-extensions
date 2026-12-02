# Network Speed Test

The macOS version provides two independent operations:

- **Broadband Speed Test**: Select "Start Broadband Speed Test" and press `Enter` to run an approximately 15-second upload and download measurement using macOS's built-in `networkQuality`. This consumes actual network traffic, potentially reaching gigabytes on high-speed connections. Results measure throughput to Apple's test service and are affected by VPNs, current network load, and test server nodes.
- **Node Check**: Use "Check Preset Nodes" at the top or the `ping test` / `network check` / `diagnose network` command to read the real default route and check the gateway, then test preset sites over TCP 443: Tencent (`www.qq.com`), Taobao (`www.taobao.com`), Bilibili (`www.bilibili.com`), GitHub (`github.com`), and Cloudflare (`www.cloudflare.com`). You can also search/enter a domain, IPv4, IPv6, or `host:port` (defaults to 443 when port is omitted), select the test row, and press `Enter`.

Website node checks use three TCP connections to the same remote address to measure average latency and consecutive sample variance, which cannot determine whether website login or application services are working. The default gateway check uses ICMP; if no gateway is provided (such as with certain VPN tunnels), the reason is shown without guessing an address.

Selecting "Stop Check" or leaving the plugin requests termination of the ongoing operation. Timeouts, insufficient permissions, or unreachable test services display an error without generating estimated speeds. Reports can be copied, and unmeasured metrics are shown as not provided.

References: [Apple Network Responsiveness Test](https://support.apple.com/en-us/101942), local `man networkQuality`.

## Platforms & Requirements

- Supported: macOS only
- Requires ZTools client 1.1.8.5 or later.
- Requires a macOS version with `networkQuality`.
- Not available on Windows: not listed in the plugin marketplace for Windows, and even if opened on Windows it only reports unavailability without showing estimated bandwidth or gateway details.

## Network & Data

- Broadband Speed Test invokes macOS's built-in `networkQuality` and connects to Apple's test service; the specific server is chosen by the system.
- Node Check connects to the 5 listed websites over TCP 443 and checks the default gateway with ICMP; when an address is entered manually, only the address you enter is contacted.
