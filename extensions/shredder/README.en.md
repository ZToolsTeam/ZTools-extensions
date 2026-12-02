# File Shredder

Select files or folders to import into the shred list, then check and confirm to overwrite file contents multiple times and rename before deleting.

## Usage

- Command: `File Shredder`.
- Does not automatically scan any local directories on open; import files to shred via "Select Files" or "Select Folder" in the top bar, drag-and-drop, or paste (selecting a folder recursively collects non-empty regular files while automatically skipping Windows system directories and internal files).
- Use the top dropdown to choose the overwrite method: 3-pass (all zeros, all ones, random; modeled after DoD 5220.22-M), 7-pass (all zeros, all ones, 5 random passes), or 1-pass (all zeros). After overwriting, files are renamed to random filenames before deletion.
- Newly imported files are unchecked by default. Before shredding, a confirmation dialog lists the files to be shredded one by one (noting the remaining count if more than 10); canceling makes no changes.
- Only checked files are processed. Successfully shredded files are removed from the list; if any fail, the dialog reports the success and failure counts along with failure reasons, and failed files remain in the list.
- The action panel supports "Remove from List" (`Ctrl+Backspace`) and "Clear List" (`Ctrl+Shift+Backspace`), which only clear the UI list without deleting files on disk.
- On SSDs, volumes with System Restore points or Volume Shadow Copy snapshots, and copy-on-write filesystems, overwrites may not land on the original physical storage locations, so data irrecoverability cannot be guaranteed.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Offline only; no data is saved.
