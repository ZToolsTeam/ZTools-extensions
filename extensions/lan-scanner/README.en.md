# LAN Scanner & WoL

Open LAN Scanner (`lan`, `ip scanner`, `lan scan`) and select a network interface to list responding hosts on the subnet along with the local machine. Press `Enter` to copy the IP, `⌘/Ctrl+Enter` to inspect ports and probe details, and use the action panel to open web services or favorite a MAC address.

Each scan checks up to 256 IPv4 addresses within the selected interface's subnet. Subnets larger than `/24` can be checked in segments via "Select Range" within the same subnet; smaller subnets use the actual subnet mask without crossing boundaries. Click "Stop Scan" at any time while scanning.

Probing covers ICMP and TCP ports `22`, `80`, `443`, `445`, `3389`, `5900`, `8080`, and `8443`. Firewalls, sleep mode, and wireless client isolation can cause missed detections; no response does not prove a device is offline or that other ports are closed. MAC addresses are enriched from the system ARP cache, and a cache entry alone is not treated as proof a host is online. TCP connect duration does not represent ping latency.

macOS 27 introduced a dedicated code-signing entitlement for reading network topology; clients without that entitlement may receive an empty neighbor table even if MAC addresses are visible in Terminal. In that case, the UI displays a clear notice while scanned IPs and ports remain usable and Wake-on-LAN accepts manually entered MAC addresses ([Apple Developer Forums](https://developer.apple.com/forums/thread/822025?page=2)).

The **Wake-on-LAN** command (`wol`, `wakeonlan`, `wake on lan`) lets you enter a MAC address or pick a saved favorite without scanning first. It sends a 102-byte magic packet to UDP port 9 on the selected interface's broadcast address. The target device must have Wake-on-LAN enabled and the network must support broadcast forwarding; a success message confirms only that the OS sent the magic packet, not that the machine powered on. Favorites are stored locally, and read failures never overwrite existing records.

On Windows, the scanner uses the system `ping` and ARP table: a host counts as ICMP-online only when a reply with TTL comes from the target itself (not a gateway "Destination host unreachable" reply). Windows also retries RST responses on closed TCP ports, which may exceed the 350 ms per-port timeout, making devices that ignore ping and have all probed ports closed more likely to be missed.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires client version 1.1.8.5 or later.
- Windows implementation is pending physical-device verification.

## Network & Data

- Probes only within the selected interface's local subnet (ICMP and the TCP ports listed above) and sends Wake-on-LAN packets only to that interface's broadcast address; never connects to external servers.
- Saved MAC favorites stay on your device.
