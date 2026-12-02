# ID Watermark

Select a JPG, PNG, or static WebP image, press `⌘/Ctrl+K`, choose "Edit Watermark Purpose" in the action panel to enter the intended use, save it, and pick a text template. Press `Enter` to save a new PNG copy or `⌘/Ctrl+Enter` to copy the watermarked image. All processing happens locally and the original image stays untouched: saving over the original file is rejected, and another existing file is overwritten only if you explicitly confirm replacement in the system save dialog.

The **Quick Watermark** (`quick watermark`, `clipboard watermark`) command reads an image from the clipboard first, lets you confirm the watermark text, and copies the result when you press `Enter`. You can also click "Read Clipboard" in the main workbench (`watermark`, `id watermark`, `add watermark`). Watermark templates populate the purpose you entered and today's date.

Input and output images are limited to 16 MiB, max 8,192 pixels per side, and max 8 × 1024 × 1024 total pixels. Output preserves the decoded original pixel dimensions (including JPEG EXIF orientation) and is always encoded as PNG. Decode, render, or write failures report an explicit error instead of producing a blank placeholder image. Watermarks only mark intended usage and cannot guarantee an image cannot be altered or misused.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires client version 1.1.8.4 or later.

## Network & Data

- Offline only; all data stays on your device.

## Development & Verification

Run `node --test extensions/id-watermark/tests/*.test.mjs` in the extensions repository root to check real declarative runtime entry points and failure boundaries. `extensions/id-watermark/tests/browser-watermark.mjs` exports browser regression tests that require an isolated test page with `OffscreenCanvas` to verify real encoding/decoding, original pixel preservation, file services, and action flows. Browser test file adapters must use test directories only, and clipboard operations use test receipts.
