# Image Base64 Converter

Convert image files or clipboard images to Base64, and restore Base64 strings, Data URLs, or SVG source code into an image preview.

## Usage

- Command: Image Base64 Converter (keywords such as `base64`, `dataurl`, `image`).
- After opening, press `Enter` to choose an image file (PNG, JPEG, GIF, WebP, or SVG, up to 10 MB per image), or press `⌘/Ctrl+Enter` to read from the clipboard (trying copied image files, clipboard images such as screenshots, and then text in order).
- You can also paste a Base64 string, `data:image/...;base64,` URL, or SVG source code directly into the input box; the right pane shows the image preview, format, and size, or explains why an input could not be recognized.
- Results are provided in five formats: Data URL, plain Base64, Markdown, HTML `<img>`, and CSS background image. Press `Enter` to copy, `⌘/Ctrl+Enter` to save as a text file, or `⌘/Ctrl+K` to open the action panel.
- Results exceeding 8 MiB cannot be copied to the clipboard and can only be saved as a text file. Saving a restored preview directly as an image file is not provided.

## Platforms & Requirements

- Supported: Windows, macOS
- Built into the client; no separate installation required.

## Network & Data

- Works offline; data stays on your local device.
