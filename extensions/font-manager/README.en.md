# Font Manager

Search locally installed fonts, preview real glyphs with custom text, and inspect embedded license and copyright metadata in font files.

## Usage

- **Commands**: Font Manager (keywords such as `fonts`, `font manager`, `font preview`), Font License (`font license`, `embedded license metadata`), and Fonts Without License Metadata (`no license metadata`, `font copyright`). The latter two pre-filter for fonts with or without embedded license metadata respectively.
- **Filtering**: Filter by font name or style in the search box, and use the adjacent dropdown to switch between All Fonts, With License Info, Without License Info, and System Fonts.
- **Preview**: The right pane renders a preview image using the selected font. If the font lacks glyphs for part of your text, a notice is shown (on macOS, system fallback fonts used are listed; characters missing from all local fonts render as placeholder boxes with a note). Click "Set Preview Text" at the top to customize the sample text (up to 160 characters).
- **Shortcuts**: `Enter` copies the font name, `⌘/Ctrl+Enter` copies a CSS `font-family` declaration, and `⌘/Ctrl+K` opens the action panel (reveal font file, view license info).
- **License Info**: Displays the raw license text, copyright notice, and manufacturer metadata embedded in the font file; this metadata alone cannot determine whether free commercial use is permitted.
- Does not install or uninstall fonts.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires client version 1.1.8.5 or later.

## Network & Data

- Offline only; all data stays on your device. Clicking "Open Font License URL" on the license details page opens the URL embedded in the font file in your default browser.
