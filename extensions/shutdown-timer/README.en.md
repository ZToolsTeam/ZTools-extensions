# Shutdown Timer

Lists preset power actions: shut down after 10, 30, 60, or 120 minutes, lock screen immediately, sleep immediately, and copy the command to cancel a scheduled shutdown.

## Usage

- Commands: `shutdown` (also `shutdown timer`, `auto shutdown`, `delayed shutdown`), `lock screen`, `sleep now`, and `cancel shutdown` all open the same list.
- Scheduled shutdown: Select a duration and press `Enter`; after confirmation, the client schedules the shutdown and displays the estimated shutdown time. When the timer expires, the system closes all programs and unsaved work may be lost. Press `Ctrl+Enter` to copy the equivalent system command (such as `shutdown.exe /s /t 600`).
- If a shutdown is already scheduled, setting another one will fail and display the reason; cancel the existing schedule first.
- Lock screen immediately / Sleep immediately: Press `Enter` to execute directly without confirmation.
- Cancel scheduled shutdown: The client does not provide a cancel API, so the plugin cannot cancel it directly. Press `Enter` on "Cancel Scheduled Shutdown" to copy `shutdown.exe /a`, then paste and run it in Command Prompt.
- Only fixed preset durations are available; custom countdowns, specific clock times, and scheduled restarts are not supported.
- When execution fails, the reason returned by the client is shown rather than reporting success.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Offline only; no data is saved.
