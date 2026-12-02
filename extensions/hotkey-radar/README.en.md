# Hotkey Radar & Cheatsheet

Detect global shortcut registrations and browse offline keyboard shortcut cheatsheets.

**macOS**: Enter `⇧⌘P` or `Shift+Cmd+P` on the detector view and press `Enter` to check, or `⌘Enter` to copy the selected combination. Switch cheatsheet apps on the right of the search bar; pressing `Enter` in the cheatsheet copies the Mac default shortcut. Both detector results and cheatsheets consistently use `⌃⌥⇧⌘` symbols; `⌘` and `⌃` are handled separately, `⌥` is Option (Alt), and the plus key is written as `Plus`.

**macOS Result Meanings**:

- **System Assigned**: This key combination is present in currently enabled macOS system keyboard shortcuts.
- **Exclusive Conflict**: macOS rejected another exclusive registration, though it does not expose the owning process name.
- **Registered by ZTools**: The current ZTools client holds this binding; checking does not unregister it.
- **Available for Exclusive Registration**: A temporary registration succeeded and was immediately released. **This does not guarantee there are no conflicts**: shared registrations in other apps, event taps, key remappers, and in-app shortcuts cannot be exhaustively enumerated.

The macOS detector reads your current keyboard layout without modifying system keybindings or terminating processes. Results reflect the state at the moment of check only. When a request fails, a required component is missing, or the layout cannot be mapped, an error is shown rather than a false "available" result. Troubleshooting steps are available in the detector's action panel.

**Windows**: A shortcut is reported as occupied only when Windows `RegisterHotKey` rejects it (system-reserved combinations such as `Win+L` and `Alt+Tab` are directly labeled as system-reserved), and currently running apps are shown only as possible sources; failed checks display "Hotkey check incomplete". Combinations containing unsupported keys display "Cannot detect". Press `Enter` on a result row to copy the combination, or type a `+`-separated combo in the search box to check it individually. In the Windows cheatsheet, `Enter` copies the Windows shortcut.

Cheatsheets list default keybindings; custom bindings depend on each application's settings. References: [Apple Mac keyboard shortcuts](https://support.apple.com/zh-cn/102650), [VS Code macOS default shortcuts](https://code.visualstudio.com/shortcuts/keyboard-shortcuts-macos.pdf), [Excel keyboard shortcuts](https://support.microsoft.com/en-us/accessibility/excel/keyboard-shortcuts-in-excel), [Photoshop merge and stamp layers](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/get-started-layers/merge-and-stamp-layers.html), [Chrome keyboard shortcuts](https://support.google.com/chrome/answer/157179), and [Edge keyboard shortcuts](https://support.microsoft.com/en-us/edge/keyboard-shortcuts-in-microsoft-edge).

## Platforms & Requirements

- Supported: Windows, macOS
- Requires client version 1.1.8.5 or later.
- macOS requires the client's Mac hotkey component; when running from source, build that component first.
- Windows implementation is pending physical-device verification.

## Network & Data

- Offline only; all data stays on your device.
