# Startup Manager

Inspect startup applications, background services, and scheduled tasks. Windows reads Registry entries, Startup folders, Services, and Task Scheduler; macOS reads user and system `LaunchAgents` and system `LaunchDaemons`.

On macOS, "Auto-start Allowed" and "Currently Running" are displayed separately. Pressing `Enter` toggles whether launch is allowed on next load without terminating running processes or starting tasks immediately. Original configuration and state snapshots are preserved before modification, and system state is re-read afterward to confirm the result.

On macOS, the filter next to the search box lets you filter by user configs, system services, scheduled tasks, disabled items, or missing-binary configs; "Restore Records" reverts previous auto-start state changes. Before restoring, it checks whether the configuration still matches the backup and stops if subsequent changes are detected. Restoring reverts to the originally active allowed state; macOS may retain an explicit enabled/disabled override record.

On macOS, this plugin lists only `launchd` configs in those three directories: "Open at Login" apps and background items registered inside an app bundle via `SMAppService` are not listed here—manage those in "System Settings > General > Login Items & Extensions". The "Scheduled Tasks" filter refers to `launchd` jobs configured with `StartInterval` / `StartCalendarInterval`, and "System Services" refers to global `LaunchAgents` and `LaunchDaemons` under `/Library`. Failed changes display the failure reason and reload the list. On macOS, read errors display specific error messages rather than treating missing permissions as having no startup items.

On Windows, read failures display "Failed to read startup items; list is unreliable", and partial source failures indicate that the list is incomplete.

Modifying system-level configs on macOS requires administrator authorization; canceling authorization is never reported as success. When a binary is genuinely missing on macOS, you can choose "Remove Invalid Config (Restorable)" from the action panel: the original plist is kept in a private recovery directory under the same parent directory, and the client retains a restore record. Restoration stops to preserve newer changes if a new file exists at the original path or if the config bytes or override state have changed. Neither cleanup nor restoration stops or starts tasks immediately; changes take effect after signing back in.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools client 1.1.8.5 or later.
- Windows implementation is pending verification on a physical machine.
