# Drive C Folder Mover

Copy large user-directory folders on Drive C (WeChat and QQ files, Downloads, Documents, Videos, and development caches) to another partition and create a directory junction at the original location so applications continue accessing them via the original path.

## Usage

- Command: `Drive C Folder Mover`.
- On launch, scans `WeChat Files`, `xwechat_files`, and `Tencent Files` under Documents, as well as Downloads, Documents, Videos, and npm, pip, and NuGet caches; only directories existing on Drive C are listed.
- Use the dropdown next to the search box to select the target location: `<Drive>:\ZToolsMoved` on any partition other than C:.
- Directories are unchecked by default and only checked items are moved; mutually nested directories (such as Documents and `WeChat Files` inside it) cannot be checked together, and migration is blocked if the selected size exceeds available space on the target partition.
- On the right-hand directory list: `Enter` migrates checked directories, `Ctrl+Enter` reveals in File Explorer, and `Ctrl+K` opens the action panel (check or uncheck). Categories on the left are for filtering only.
- Before migrating, the plugin lists the target directories for confirmation and opens a dialog to choose the target drive (such as `D:\`) for authorization. If a folder or file with the same name already exists at the destination, or if the source path is already a directory junction, that directory is skipped without merging or overwriting.
- Migration copies files to the destination first, renames the original directory as a backup, creates the junction, and deletes the backup upon success. File modification timestamps after copying reflect the copy time.
- If any directory fails to migrate, the operation stops immediately and remaining directories are not processed. When the original directory is confirmed intact, the files copied to the destination during this attempt are deleted; if integrity cannot be confirmed, they are kept and you are prompted to inspect manually. Any folder containing `.ztools-mover-bak-` next to an original path is a backup left behind by an interrupted migration.
- The plugin has no built-in move-back feature. Exit related applications (such as WeChat and QQ) before migrating.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Works offline; data stays strictly on your local device.
