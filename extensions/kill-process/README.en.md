# Kill Process

List running processes sorted by memory or CPU usage and terminate a single process or an entire process tree after confirmation.

## Usage

- **Command**: Kill Process (`kill-process`).
- **List & Filtering**: Displays process name, PID, memory, CPU, and thread count (fields unavailable from the client are omitted), refreshing automatically every 2 seconds (pausable at the top). If reading fails, the reason is shown in the top status bar. Filter in the search box by process name, PID, or executable path, and sort via the adjacent dropdown by Memory, CPU, Name, or PID.
- **Shortcuts**:
  - `Enter`: Terminate process.
  - `Ctrl+Enter`: Force terminate process.
  - `Ctrl+Shift+Backspace`: Terminate entire process tree.
  - `Ctrl+D`: View details (executable path and launch command line).
  - `Ctrl+O`: Reveal executable in File Explorer (omitted if path is unavailable).
  - `Ctrl+C`: Copy PID.
  - `Ctrl+Shift+C`: Copy executable path (omitted if path is unavailable).
  - `Ctrl+R`: Refresh manually.
  - `Ctrl+K`: Open the action panel.
- **Safety & Confirmations**: Every termination action shows a confirmation prompt. Normal termination asks the app to exit cleanly, which may trigger a save prompt or be refused—use force terminate if needed. Force terminate and process-tree termination discard unsaved data. Critical system processes such as `csrss.exe`, `explorer.exe`, `svchost.exe`, `winlogon.exe`, `lsass.exe`, and `dwm.exe` cannot be terminated.
- **Verification**: Process names are re-checked before terminating so a reused PID is never killed by mistake. Failures (such as insufficient permissions or refusal to close) display the reason.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Offline only; all data stays on your device.
