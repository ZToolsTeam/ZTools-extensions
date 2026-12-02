# Context Menu Manager

List command entries in the Windows Explorer right-click menu for files, folders, and folder backgrounds (Registry `shell` subkeys), enable or disable them individually, and switch to the Windows 11 classic context menu.

## Usage

- Command: Context Menu Manager (main plugin command).
- Scans `*\shell` and `Directory\shell` under both Current User (`HKCU`) and Local Machine (`HKLM`), as well as `Directory\Background\shell` under Current User (`HKCU`). Lists up to 40 items per location (the status bar warns if the cap is reached). Shell extensions (`shellex`) are excluded.
- Filter by location on the right side of the search bar: All Files, Folders, Folder Background, or Disabled.
- `Enter` enables or disables the selected entry (by writing or deleting the `LegacyDisable` Registry value and reading it back to verify); `Ctrl+Enter` copies the Registry path; `Ctrl+Shift+C` copies the execution command (when present); `Ctrl+K` opens the action panel.
- Entries with an unrecognized status cannot be enabled or disabled; `Enter` copies the Registry path instead.
- Modifying system-wide (`HKLM`) entries requires running ZTools as Administrator; otherwise an error is reported.
- The "Windows 11 Context Menu Mode" entry toggles between the classic full menu and the Windows 11 default. It applies to Windows 11 only and requires restarting Explorer or signing out and back in to take effect; before toggling, its current mode is shown as "Unrecognized".
- When reading fails, the failure reason is displayed rather than showing an empty list.

## Platforms & Requirements

- Supported: Windows only
- Windows implementation is pending verification on physical hardware.

## Network & Data

- Works offline; data stays on your local device.
