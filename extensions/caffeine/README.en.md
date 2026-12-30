# Keep Awake (Caffeine)

Prevent your system from sleeping automatically for a set duration, with an option to keep the display awake as well.

## Usage

- Commands: Type `caffeine`, `keep awake`, or `prevent sleep` in the launcher to open the duration list; type `caffeine toggle` or `toggle awake` to open the plugin and immediately toggle keep-awake on or off (turning it on uses Indefinite duration and "Keep display on + prevent system sleep" mode). Keywords such as `enable awake` and `disable awake` also perform a toggle rather than forcing on or off.
- Available durations: Indefinite (until manually stopped), 15 minutes, 30 minutes, 1 hour, 2 hours, and 4 hours. Select an option and press `Enter` to activate.
- Select the mode from the top dropdown: "Keep display on + prevent system sleep" or "Allow display sleep, keep system awake". Changing the mode does not affect an active session and takes effect the next time you enable it.
- Once active, the status bar shows the remaining time. Pressing `Enter` ("Stop Keep Awake") on the active duration ends it early; if the active row is filtered out by search, "Stop Keep Awake" appears in the status bar. When status cannot be read, the reason and a "Retry Query" action are shown.
- Shares the same global keep-awake session with the "System Quick Actions" plugin so toggling in either place stays in sync.
- Keep-awake requests are released upon expiration, manual stop, closing the plugin window, disabling or uninstalling the plugin, or quitting the client, restoring your normal system power settings. It does not block manual screen locking or lid-close sleep.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires client version 1.3.4.0 or later.

## Network & Data

- Works offline; stores no data.
