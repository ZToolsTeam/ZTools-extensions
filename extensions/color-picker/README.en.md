# Color Picker

Convert between color formats, check WCAG accessibility contrast ratios, and save favorite colors to a local palette.

## Usage

- Commands: Color format conversion (keywords such as `color convert`, `hex to rgb`, `rgb to hex`, `oklch`, `cmyk`, `hsl`) and WCAG accessibility contrast check (`contrast`, `wcag`, `contrast check`, `color accessibility`). For contrast checking, enter foreground and background colors (e.g., `#333333 #FFFFFF`) to view the contrast ratio and AA/AAA pass status for normal and large text; if only one color is entered, it checks against both white and black backgrounds.
- Enter `#RGB`, `#RRGGBB`, `#RRGGBBAA`, `rgb()`, `hsl()`, `hsv()`, `oklch()`, `cmyk()`, or a CSS color name to list HEX, RGB, HSL, OKLCH, HSV, CMYK, HEX with alpha, Tailwind arbitrary value, and CSS variable formats. Out-of-gamut sRGB colors are clamped to the nearest sRGB color with a notice.
- The right pane displays the color swatch, contrast ratios against white and black text, WCAG grade (`AAA`, `AA`, `AA Large`, or `Fail`), recommended text color, as well as complementary, analogous, triadic, and monochromatic gradient palettes.
- Press `Enter` on any format row to copy it, `⌘/Ctrl+Enter` to save to your palette, or `⌘/Ctrl+K` to open the action panel (such as pasting into the active application). In the palette view, press `Enter` to copy HEX or `⌘/Ctrl+Enter` to inspect all formats; removing an item or clearing the palette is available in the action panel. The palette holds up to 100 colors, and removing a single color or clearing the palette requires confirmation.
- Screen color picking (eyedropper) is not provided.

## Platforms & Requirements

- Supported: Windows, macOS
- Built into the client; no separate installation required.

## Network & Data

- Works offline; data stays on your local device.
