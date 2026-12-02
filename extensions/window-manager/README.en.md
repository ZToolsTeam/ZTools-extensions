# Window Manager

Snap the active window to left/right halves or thirds, or maximize, center, and resize it in steps.

## Usage

- Command: `window snap` (also `split window`, `window layout`, `window manager`). Two additional commands (window always-on-top/opacity adjustment and active window search/switch) currently open this same tiling action list; always-on-top, opacity adjustment, and window switching are not yet available.
- Select an action and press `Enter` to run it, `Ctrl+Enter` to open preferences, or `Ctrl+K` to open the action panel to view action details (`Ctrl+D`), toggle the detail pane (`Ctrl+B`), or copy recommended shortcuts (`Ctrl+C`).
- Currently supported actions: Left / Right / Top / Bottom Half, Left / Center / Right Third, Left / Right Two-Thirds, Maximize, Center, Reasonable Size, Make Larger, Make Smaller, and Restore Previous Position. Other items shown in the list (Center Half, Top / Middle / Bottom Third, Center Two-Thirds, Quarters, Sixths, Almost Maximize, Maximize Height or Width, Minimize, Move Across Displays, etc.) are not yet supported by the client—running them produces no window change and no prompt.
- Moving windows relies on the client's native helper component; if the component is not running or moving fails, no prompt is shown either.
- Gap margins and the "Almost Maximize" ratio in preferences do not currently affect actual window layout.
- Shortcut labels shown on the right are recommended combinations that you can copy; the plugin does not register global hotkeys.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Offline only; preferences are stored locally.
