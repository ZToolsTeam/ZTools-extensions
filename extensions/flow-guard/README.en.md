# Network Traffic Monitor

Inspect active TCP/UDP connections and listening ports for local processes, categorized into public, LAN, and loopback addresses, with the ability to force-terminate processes that are accessing the network.

## Usage

- **Command**: Network Traffic Monitor (`flow-guard`).
- **List & Filtering**: Displays process name, PID, local/remote address and port, and connection state. Filter in the search box by process name, PID, executable path, port, or IP, and use the adjacent dropdown to switch between All Connections, Public Only, LAN, Listening Ports, TCP Only, UDP Only, or Group by Process. Up to the first 120 connection entries are displayed.
- **Scope & Refresh**: Displays connection state only—it does not measure network speed or traffic volume, and cannot throttle bandwidth. The list is read once on open and must be refreshed manually; if reading fails, the reason is shown in the top status bar.
- **Shortcuts**:
  - Connection details view: `Enter` force-terminates the process, `Ctrl+Enter` (or `Ctrl+C`) copies the connection info, `Ctrl+O` reveals the executable in File Explorer (omitted if path is unavailable), `Ctrl+R` refreshes, and `Ctrl+K` opens the action panel (such as filtering to connections for that process only).
  - Grouped by process view: `Enter` views all connections for that process, and `Ctrl+Enter` force-terminates the process.
- **Process Termination**: "Force Terminate" kills the entire process rather than closing a single socket, so unsaved data in that app will be lost; confirmation is required first. The plugin does not block the app from reconnecting later—once reopened or auto-restarted, it can access the network again. System processes such as `System`, `svchost.exe`, `lsass.exe`, `dns.exe`, `csrss.exe`, and `services.exe` cannot be terminated. Failures (such as insufficient permissions) display the reason.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Offline only; only reads local connection and port tables.
