# Archive Manager

Inspect archive contents, extract selected entries or entire archives, and pack multiple files or folders into ZIP / 7Z / TAR archives. Standard ZIP browsing, extraction, and creation work out of the box; provisioning the on-demand `7zz` extension unlocks 7Z / RAR / TAR and password-protected archives.

## Usage

- **Commands**:
  - Inspect & extract archives (`archive`, `unzip`, `zip`, `7z`);
  - Create archive (`compress`, `pack zip` — opens directly in Pack mode);
  - Extract documents (`archive docs` — opens Browse mode where you can filter office documents by category tag or keyword).
- **Browse & Extract Mode**:
  - Pick or drag in an archive to inspect its entries, uncompressed sizes, and category tags (Folder / Document / Media / Code / Executable / Other) with instant keyword filtering.
  - Automatically detects and blocks unsafe traversal entries (Zip Slip such as `..` or absolute paths) to protect the destination folder.
  - Extract checked entries or the entire archive to a chosen directory, with task cancellation supported while running.
- **Pack Mode**:
  - Switch to Pack mode in the workbench (or launch via the Create Archive command), add multiple files/folders or drag sources in, and choose a compression level (`0` Store / `1` Fast / `5` Normal / `9` Maximum). Standard `.zip` packing works immediately without extra downloads.
- **On-Demand `7zz` Extension**: When `7z-family` is not yet provisioned, only standard ZIP options are shown. Click **Prepare 7zz Extension** when prompted to unlock **7Z / RAR / TAR** browsing and extraction, **7Z / TAR** archive creation, and password input for encrypted archives.
- **Actions & Shortcuts**: Use workbench buttons and `Ctrl+K` (Action Panel) to pick archives, extract, pack, cancel running tasks, copy entry paths, or reveal the source archive in File Explorer. Press `Ctrl+Shift+Delete` to move the source archive to the Recycle Bin.

## Platforms & Requirements

- Supported: Windows only (requires ZTools client `>= 1.3.0.4`).
- Unencrypted standard ZIP runs directly in the client's isolated worker with zero downloads; 7Z / RAR / TAR and encrypted archives rely on the client's on-demand `7zz` component.

## Network & Data

- All archive inspection, extraction, and compression run locally offline; no files are uploaded.
- Network access is only used when downloading the `7zz` extension component on first use.
