# Process & Port Monitor

Inspect CPU and memory usage of local processes, look up which process is using a port, terminate processes, or reveal executable files in folder.

## Usage

- Commands: `process monitor` (`kill process`, `task manager`, `high cpu`); port lookup: `port` (`port lookup`, `netstat`, `free port`). You can also enter `port:8080` in the search box to query a specific port.
- The list refreshes every 2 seconds by default; pause auto-refresh at the top or refresh manually (`Cmd/Ctrl+R`). Use the dropdown to sort by Memory, CPU, Name, or PID, or filter to High Load Processes, System Services, User Apps, or Local Port Usage.
- Select a process and press `Enter` to terminate it, or `Cmd/Ctrl+Enter` to force-kill the process tree (both ask for confirmation). `Cmd/Ctrl+K` also provides Graceful Close, Reveal File Location (`Cmd/Ctrl+O`), Copy PID (`Cmd/Ctrl+C`), Copy Executable Path (`Cmd/Ctrl+Shift+C`), Copy Launch Command Line (reports unavailable if not provided by the system), and View Digital Signature & Hosted Services (`Cmd/Ctrl+I`).
- Critical kernel and session management processes are protected and cannot be terminated; on macOS, terminating system UI processes such as Dock or Finder displays an extra warning. If a graceful close does not respond, a second confirmation is required before force-killing.
- Termination failures (such as insufficient permissions) report the failure reason.
- Port lookup: when no port is entered, lists only processes listening on TCP or bound to UDP local ports; entering a specific port matches all connections on that port. On macOS, if the system restricts port inspection to current-user processes, the status bar warns that ports used by system services may not appear.
- On macOS, per-process CPU usage matches Activity Monitor: 100% equals one core (multi-threaded apps can exceed 100%) using the system's roughly 1-minute smoothed average, while total CPU load at the top is calculated across all cores. macOS does not expose digital signatures, hosted services, or launch command lines, and those actions report unavailable accordingly.

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- Works offline; no data is saved.
