# Audio Device Switcher

View macOS audio output and input devices, switch the system default device, and adjust device volume and mute state.

## Usage

- Commands: Type `audio`, `speaker`, or `headphone` in the launcher to open the device list; type `mic` or `microphone` to show input devices only; type `mute` or `unmute` to directly toggle the mute state of the current default output device (no-view mode; both `mute` and `unmute` act as a toggle).
- Use the top dropdown to filter by All Devices, Output Devices, Input Devices, or Favorites; use the search box to find devices by name or connection type (such as Bluetooth, USB, or HDMI).
- `Enter`: Set the selected device as the system default output or input device; `⌘K`: Open the action panel to mute/unmute, set volume (0–100), increase/decrease volume by 10%, mark as favorite, or view device info.
- Unsupported actions (setting as default, software volume, or mute) are hidden for that device. Devices that are already the default no longer show "Set as Default"; pressing `Enter` on them directly toggles mute (or sets volume if mute is unsupported).
- After every switch, volume change, or mute toggle, the plugin reads back the system state to verify the change and reports the failure reason if it did not take effect (e.g., "System did not switch to the selected device" or "Device volume did not reach the requested value").

## Platforms & Requirements

- Supported: macOS only
- Requires client version 1.1.8.5 or later.
- Reading and writing audio devices relies on the macOS audio component bundled with the client; when unavailable, the list displays "Unable to read audio devices" and the reason.

## Network & Data

- Works offline; "Favorite Devices" records are stored locally only.
