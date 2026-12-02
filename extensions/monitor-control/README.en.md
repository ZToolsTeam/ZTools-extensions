# Monitor Brightness & Control

Search `brightness` (`monitor`, `display`, `ddc`) to open the display list. Press `Enter` to increase the current monitor's brightness, or `Cmd/Ctrl+Enter` to decrease it. You can also choose "Set Brightness..." or "Set Contrast..." in the action panel to enter a percentage, or use "Unified Brightness..." above the list to adjust all monitors supporting hardware brightness.

## Usage

- macOS reads real system monitor states: Apple displays use the system brightness interface, while external monitors supporting DDC/CI use hardware control. Brightness and contrast are detected independently, and unsupported controls are omitted; availability depends on the monitor, adapters/cables, mirror mode, and OS version. Software overlay dimming is not used to simulate hardware brightness.
- Windows: external monitors use DDC/CI and laptop built-in screens use the system backlight interface, sharing the same UI as macOS.
- Connections and current values are verified before adjustment, and actual hardware levels are read back afterward. If multi-monitor adjustment fails, original values are restored where possible; if a display disconnects or its state was changed externally, the plugin prompts you to rescan instead of overwriting other changes. When a display uses discrete hardware steps, the resulting value may differ slightly from the entered percentage and reflects the rescanned value.
- Search `sleep monitor` (`turn off screen`, `display sleep`) to send a display-off request to the system. Whether the screen also locks depends on your system settings.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools 1.1.8.5 or later.
- Windows implementation is pending real-device verification.

## Network & Data

- Works offline; data stays strictly on your local device.
