# Offline Text OCR

Recognize text on screen, in the clipboard, and in image files completely offline: macOS uses the built-in Vision framework, while Windows uses the client's bundled PP-OCRv5 Chinese recognition model (Korean uses Windows system OCR). You can also open it directly by typing `ocr` in the search box.

## Usage

- **Screenshot OCR** (`ocr region`, `screenshot ocr`, `capture text`): Minimizes the ZTools window, lets you drag to select a screen region and press `Enter` (`Esc` to cancel). Recognized text is copied straight to the clipboard with a system notification.
- **Clipboard OCR** (`clipboard ocr`, `paste ocr`): Recognizes text from the image currently on the clipboard and copies the result back to the clipboard. Shows a prompt if no image is on the clipboard.
- **Offline Text OCR** (`ocr`, `text ocr`, `image to text`): Result workbench.
  - Top "Screenshot OCR" (`Cmd/Ctrl+N`): Select a screen region to recognize; the window reappears afterward and copies the result automatically.
  - Top "Add Images" (`Cmd/Ctrl+O`): Select multiple images at once to process sequentially with progress in the status bar; images already in the list move to the top and are re-recognized without duplicates.
  - Action panel "Select Folder..." (`Cmd/Ctrl+Shift+O`): Choose a folder to recursively queue up to 5 directory levels and up to 100 supported images per batch; you can also drag and drop or paste images and folders directly.
  - Action panel "Recognize Clipboard Image" (`Cmd/Ctrl+Shift+V`): Copies the result automatically.
  - The right pane shows full text for each result. Press `Enter` on a succeeded item to copy text, or `Enter` on a failed item to retry (re-recognizes images with the current language, or re-captures screenshot/clipboard and replaces the failed entry on success). `Cmd/Ctrl+R` re-recognizes an image, `Cmd/Ctrl+Shift+C` copies all results, `Cmd/Ctrl+Shift+Backspace` clears finished items, and `Cmd/Ctrl+K` lets you reveal the original image in file manager or remove it from the list.
  - You cannot start a new recognition task while one is running; closing the plugin before an item finishes marks it as "Recognition Interrupted" on next open.
  - Use the search box to filter by filename or recognized text.
- **Recognition Language**: Choose on the right of the workbench search bar—Simplified Chinese (default, mixed Chinese/English), English, Japanese, or Korean. Your selection is saved and applies to Screenshot OCR and Clipboard OCR as well.
- **Supported Formats**: PNG, JPEG, BMP, GIF, TIFF; macOS also supports HEIC and WebP (Windows requires corresponding system image extensions). On macOS, single images are limited to 16 MB; oversized images above the recognition limit are downscaled before OCR.

## Platforms & Requirements

- Supported: macOS, Windows; requires ZTools 1.1.8.9 or later.
- macOS: Screenshot OCR requires granting Screen Recording permission to ZTools in System Settings > Privacy & Security.
- Windows: Simplified Chinese, English, and Japanese use the bundled model with no language pack needed; Korean, as well as fallback when the bundled model is unavailable, uses Windows system OCR and requires installing the corresponding OCR language pack (Settings > Time & language > Language > add the language and install Optical Character Recognition); a prompt is shown if missing.
- Windows: Screenshot and clipboard OCR via Windows system OCR were verified on a real machine on 2026-11-03; bundled-model recognition is pending real-device verification.

## Network & Data

- Works offline; images are recognized strictly on your local device.
- Temporary captures from region selection and clipboard images are deleted immediately after recognition.
- Recognition results are kept in memory only and cleared when ZTools exits.
