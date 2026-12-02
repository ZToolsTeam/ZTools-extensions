# Batch Image Compressor

Batch compress, resize, and convert PNG, JPG, WebP, BMP, GIF, TIFF, and AVIF images. Results are saved as new files in the original folder without modifying the source images.

## Usage

- Commands: Batch compress images (`compress image`, `image compressor`), compress attachments for forms and expenses (`300kb image`, `expense attachment`), batch convert PNG/WebP/BMP to JPG (`convert to jpg`, `webp to jpg`), and convert scanned documents to grayscale (`grayscale`, `scan to bw`).
- Import images or entire folders via **Select File** or **Select Folder** at the top (scans up to 5 levels deep, up to 500 images per batch, automatically skipping `*_opt` files produced by this plugin), or drag and drop into the window, paste, or choose **Add from Clipboard** in the action panel.
- Switch presets on the right side of the search bar: Standard Compression, Form/Expense Attachment (300 KB check), Batch Convert to JPG, Batch Convert to PNG, Max Edge 1920px, or Scan to Grayscale; further adjust output format, quality tier (High / Medium / Low), and dimension limits on the left.
- `Enter`: Process checked images; `Ctrl+Enter`: Reveal in File Explorer (reveals the output file after successful processing); `Ctrl+S`: Process only the current image; `Ctrl+Shift+C`: Copy output file path (after successful processing); `Ctrl+O`: Select files; `Ctrl+Shift+O`: Select folder; `Ctrl+Backspace`: Remove from list; `Ctrl+Shift+Backspace`: Clear list (without touching disk files); `Ctrl+A`: Select all or deselect all; `Delete`: Move original image to the Recycle Bin (with confirmation); `Ctrl+K`: Open the action panel.
- Results are saved as `<original_name>_opt.<ext>`. If a file with the same name already exists, `_opt_2` or a timestamped suffix is used instead so existing files are not overwritten.
- Converting to JPG is lossy; when keeping PNG format, Medium and Low quality tiers reduce color depth (High does not). The Form/Expense Attachment preset converts to JPG at Low quality with a maximum edge of 1280px; it does not repeatedly re-compress to meet a target file size and instead flags images that remain over 300 KB after processing.
- When keeping the original format without resizing or grayscale conversion, images that become larger after re-encoding output the same content as the original; any output that is not smaller than the original is labeled "Not smaller".
- Transparent areas may turn black when converting to JPG; re-encoding does not preserve photo orientation tags, so some portrait photos may appear sideways after output.
- Processing WebP images requires `ffmpeg` to be installed locally.

## Platforms & Requirements

- Supported: Windows only
- Built into the client; no separate installation required.
- Windows implementation is pending verification on physical hardware.

## Network & Data

- Works offline; data stays on your local device.
