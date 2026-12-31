# System Commands

Consolidate common system actions—lock screen, sleep, hibernate, restart, shut down, sign out, scheduled countdown shutdown (preset/custom minutes and cancel command), system volume and mute, toggle hidden files, empty Recycle Bin, and keep awake—into a single list executed with `Enter`.

## Usage

- Commands: Open from the launcher using keywords such as `system tools`, `lock`, `sleep`, `shutdown`, `shutdown timer`, `cancel shutdown`, `mute`, or `empty trash`. Only the actions listed below are included; Registry Editor, Group Policy, Services, and Device Manager entries are not provided.
- Filter by category to the right of the search box: Power & Session, Scheduled Shutdown, System Audio, Files & Maintenance.
- Type a custom countdown in minutes (such as `45`, `45m`, or `shutdown 45`, within 1–1440 minutes) to dynamically generate a custom scheduled shutdown entry; press `Ctrl+Enter` on any scheduled shutdown item to copy the equivalent `shutdown.exe /s /t <seconds>` command.
- To cancel a scheduled shutdown, select "Cancel Scheduled Shutdown" to copy `shutdown.exe /a` and run it in Command Prompt.
- Press `Enter` to execute the selected action.
- Restart, Shut Down, Scheduled Shutdown, Sign Out, and Empty Recycle Bin are marked as requiring confirmation: pressing `Enter` opens a confirmation dialog first, and canceling performs no action. There is no option to skip confirmation.
- Volume Up, Volume Down, and Mute behave like pressing the corresponding media key on your keyboard once.
- Hibernate requires hibernation to be enabled on your system.
- After toggling hidden files, already open File Explorer windows must be refreshed to reflect the change.
- Enabling Keep Awake keeps the screen on and prevents automatic sleep; run it again to disable, or exit ZTools to release it.
- If execution fails, the reason returned by the client is displayed rather than reporting success.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Offline only; data is stored locally only.
