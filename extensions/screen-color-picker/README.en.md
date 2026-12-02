# Screen Color Picker

Read the pixel color at the mouse cursor position on screen, and convert and copy between HEX, RGB, HSL, HSV, CMYK, and other formats.

## Usage

- Command: `Screen Color Picker`
- Enter HEX (such as `#0A84FF`), `rgb(...)`, `hsl(...)`, or a color name in the search box to view converted formats and WCAG contrast ratios in the list.
- Picking colors: Click the "Screen Eyedropper" button at the top or choose "Screen Eyedropper" in the action panel. It samples the single pixel under the mouse cursor at the moment of trigger with no magnifying glass UI, then writes to the clipboard according to your "Default Copy Color Format". The plugin window stays visible during picking, so clicking the button samples the button's color; to sample elsewhere on screen, first move the cursor to the target spot (not covered by the ZTools window), then press `Ctrl+K` on the HEX row to open the action panel and select "Screen Eyedropper".
- Select a format and press `Enter` to copy (on the HEX row, `Enter` opens color details and `Ctrl+Enter` copies); the detail view lets you copy any format, inspect color harmonies, or paste the color directly into the foreground app.
- Save colors to your palette (up to 30 swatches), remove individual colors, or clear the palette.
- Picking failures report the failure reason.

## Platforms & Requirements

- Supported: Windows only
- Windows implementation is pending real-device verification.

## Network & Data

- Works offline; the color palette is saved strictly on your local device.
