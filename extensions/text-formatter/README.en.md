# Text Formatter

Format text with automatic CJK-Latin spacing, Chinese/English punctuation conversion, full/half-width conversion, letter casing and identifier naming styles, line deduplication/sorting, and Simplified/Traditional Chinese conversion. Lists 24 conversion results at once; select one to preview on the right and copy.

## Usage

- Command: `Text Formatter` (primary plugin command).
- The first row holds the input text: press `Enter` to open the multiline editor (`⌘/Ctrl+Enter` to apply), or `⌘/Ctrl+Enter` to paste from the clipboard; when empty, sample text is used for demonstration. The search box filters conversion methods only (for example, typing `uppercase`, `line numbers`, or `traditional`).
- On any result row: press `Enter` to copy the result, `⌘/Ctrl+Enter` to set that result as the new input text so you can chain multiple conversions, or `⌘/Ctrl+K` to open the action panel.
- The right preview shows up to the first 10,000 characters, while copying always uses the full result. Conversions that produce no output for the current text do not copy empty content.
- `camelCase` / `snake_case` / `kebab-case` naming converts line by line (one identifier per line), recognizing case boundaries such as `userName` and `HTTPServer`; CJK characters and punctuation are excluded from identifiers, and lines without English words show no output.
- Converting English punctuation to Chinese punctuation skips inline code, URLs, and email addresses; Markdown formatting leaves code blocks untouched.
- Simplified/Traditional Chinese conversion uses OpenCC dictionary data, converting Simplified Chinese to Traditional Chinese (Taiwan standard); see `THIRD_PARTY_NOTICES.md` for data sources.

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- Offline only; text is processed locally and is not saved.
