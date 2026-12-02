# Network Rescue

Inspect network adapter addresses, DNS resolution, internet connectivity, proxies, and the hosts file, and run repair actions including flushing the DNS cache, disabling the system proxy, resetting Winsock, and restoring default firewall policies.

## Usage

- Command: `Network Rescue`.
- Automatically diagnoses on open: whether a usable local IPv4 address exists, whether `www.baidu.com` resolves, whether TCP port 53 on `223.5.5.5` is reachable, whether proxy environment variables are set, and the number of active rules in the hosts file (more than 50 rules is flagged as abnormal). Winsock and Network Location Awareness service statuses are inferred solely from usable IP availability; firewall status is not actively probed.
- Available repair actions: Flush DNS Cache (`ipconfig /flushdns`), Disable System Proxy (sets registry `ProxyEnable` to `0`), Reset Winsock (`netsh winsock reset`), Renew DHCP Address (`ipconfig /renew`), Restore Default Firewall Policy (`netsh advfirewall reset`), and Restart Network Location Awareness Service; "Check hosts" and "Connectivity Check" are read-only checks that make no changes.
- `Enter` runs the selected repair action, `Ctrl+Enter` copies the command shown in the list (which may differ slightly from the exact executed command—for example, Reset Winsock runs only `netsh winsock reset`, and Renew DHCP runs only `ipconfig /renew`), `Ctrl+R` re-runs diagnostics, and `Ctrl+K` opens the action panel; when issues are detected, you can repair all abnormal items at once from the top bar or action panel.
- Repairs execute without an extra confirmation prompt. Restoring the default firewall policy removes any custom firewall rules you added. Resetting Winsock, restoring the firewall, and restarting the Network Location Awareness service require running ZTools as Administrator, otherwise they report failure.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Diagnostics resolve `www.baidu.com` and connect to TCP port 53 on `223.5.5.5` (Alibaba Public DNS) to test internet reachability; no data is uploaded.
