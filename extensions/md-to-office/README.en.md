# Markdown to Word

Convert Markdown text or files locally into a new Word (`.docx`) copy, or copy as rich text ready to paste into Word or WPS.

## Usage

- Commands: `md to word`, `markdown to word`, `export word`; `copy for word` (`clipboard to word`, `rich text paste`) reads the clipboard and immediately copies rich text using the default Formal Document style.
- Reads the clipboard on open; you can also click "Open File" at the top to choose a UTF-8 encoded `.md`, `.markdown`, or `.txt` file, or select "Edit Markdown" in the action panel. Maximum size is 256 KiB per document.
- Choose the layout style (Formal Document, Business Report, Academic Three-Line Table), body font size, and first-line indentation on the left.
- With a document selected, press `Enter` to save a new `.docx` copy, or `Cmd/Ctrl+Enter` to copy as rich text; `Cmd/Ctrl+K` also provides Edit Markdown and Copy Raw Markdown.
- Supports headings, bold, italic, strikethrough, lists, tables, links, and code blocks. Images keep only alt text and URL without downloading images or reading referenced local files; raw HTML is kept as plain text; code blocks preserve monospace formatting and line breaks without syntax highlighting.
- Saving as `.docx`: When choosing an existing file, it is overwritten only after you confirm replacement in the system save dialog; canceling the dialog generates no file. Errors are shown if any content cannot be preserved, or if file writing or clipboard verification fails.
- Actual rendered fonts depend on the device opening the document; the Formal Document style is a layout preset and does not imply compliance with any formal publishing standard.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools 1.1.8.5 or later.

## Network & Data

- Works offline; data stays strictly on your local device.
