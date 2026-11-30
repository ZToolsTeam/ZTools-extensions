# Office Document Slimmer

Recompress Word, PowerPoint, and Excel documents (`.docx`, `.pptx`, `.xlsx`) locally while preserving original image bytes; optionally remove author properties and comments, or export embedded original images as a ZIP archive. Always saves a new copy without modifying the original file.

## Usage

- Commands: `office slim` (`compress ppt`, `compress word`, `compress excel`), `clean office metadata` (`strip doc privacy`, `remove comments`), and `extract doc images` (`extract ppt images`, `export word images`). The first two open the same processing view, and the third exports original images.
- Click "Select Document" to choose files. The list shows file size, original image count, and whether author properties or comments are present; press `Enter` to start processing and choose where to save the new copy.
- Repackages the document structure at the highest compression level without re-encoding images, so the output size is not guaranteed to be smaller.
- "Remove Author Properties & Comments" (enabled by default) deletes author, last-modified-by, and revision number properties, along with comments and in-body comment markers; personal information inside the document body and tracked revision content are preserved.
- Exporting original images packages embedded images inside the document sequentially into a `.zip` file; if the document contains no images, export is declined with a notice.
- The new copy must match the original document format (`.zip` for image export) and cannot overwrite the original file; when choosing another existing file, it is overwritten only after confirming replacement in the system save dialog. Maximum document size is 16 MiB; the archive is read back and verified before saving completes.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools 1.1.8.5 or later.

## Network & Data

- Works offline; data stays strictly on your local device.
