# ZIP Archive Manager

Browse files inside local ZIP archives without extracting them first; extract the entire archive or only checked files.

## Usage

- Commands: Browse ZIP archive contents and extract all or selected files (keywords such as `unzip`, `zip`, `archive`, `extract zip`, `inspect zip`), and Extract office documents from a ZIP archive (`extract docs`, `archive docs`, `unzip documents`). Both commands open the same view; "Extract office documents from a ZIP archive" filters for office documents by default. The "Pre-extraction Check" section in the left pane shows the target extraction location and whether any out-of-bounds paths or encrypted entries exist.
- The list starts empty. Import `.zip` files or folders containing `.zip` files via **Select File** or **Select Folder** at the top (or press `Ctrl+O` / `Ctrl+Shift+O`), or drag and drop / paste files and folders directly. Switch between archives using the dropdown next to the search box. Filter by file type in the left pane; the right pane lists archive entries by uncompressed size and supports searching by filename, path, or CRC32. Filenames automatically detect UTF-8 and GBK encodings. When reading fails, the reason is shown directly in the right pane.
- Press `Enter` on an entry in the right pane: extracts the entire archive if nothing is checked, or extracts only the checked files if any are checked. `Ctrl+Enter` reveals the archive in File Explorer; `Ctrl+S` extracts only the current file; `Ctrl+T` verifies the archive; `Ctrl+Backspace` removes the current archive from the list (without deleting the file on disk); `Ctrl+Shift+Backspace` clears the list; `Ctrl+K` opens the action panel (verify, copy path in archive, move to Recycle Bin, etc.).
- Full extraction: if the archive contains a single top-level folder, it extracts directly into the archive's parent directory; otherwise it extracts into a same-named folder next to the archive. Extracting selected files places them into a same-named folder while preserving their internal paths. A confirmation prompt shows the target folder before extraction; existing files with the same name at the destination will be overwritten.
- Entries containing `../` or absolute paths are flagged and rejected from extraction. Archives containing encrypted entries do not support extraction yet and will display a notice.
- "Verify" reads the archive directory, checks for out-of-bounds paths and encrypted entries, and computes the SHA-256 hash of the entire file without extracting or checking individual entry CRC32 values.
- Moving the original archive to the Recycle Bin requires confirmation.
- Currently supports ZIP only; 7Z, RAR, and TAR are not supported, and archive creation is not provided.

## Platforms & Requirements

- Supported: Windows only
- Built into the client; no separate installation required.

## Network & Data

- Works offline; data stays on your local device.
