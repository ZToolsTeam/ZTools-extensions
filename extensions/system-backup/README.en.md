# Config Snapshot Backup

On Windows or macOS, save selected configuration files or folders in a local ZIP snapshot and restore them to a folder you choose.

## Create a snapshot

1. In backup mode, select the files or folders to include and choose an output folder. The plugin reads only the sources you authorize.
2. Check the sources and credential settings. The plugin excludes SSH private keys and files such as `.pem`, `.key` and `.env` by default. Including them requires confirmation. Protected system paths and hosts files are blocked.
3. Choose **Create ZIP Snapshot**. The ZIP includes a SHA-256 manifest. If multiple sources would use the same archive path, adjust the selection and try again.

Standard ZIP snapshots do not require 7z. Each snapshot supports up to 4095 files. Rename files containing consecutive dots first. If a custom SSH private key cannot be excluded automatically, backup stops. Select safe files individually. The app reads each file to build the manifest. If a file exceeds 16 MiB or cannot be read, the backup stops and shows the file path. Adjust your selection and try again.

## Preview and restore

1. Switch to restore mode. Choose a snapshot ZIP and a destination folder. An empty folder is a good choice for a first restore.
2. Once both paths are set, the plugin inspects the archive and lists new files and conflicts. Press `⌘R` (`Ctrl+R` on Windows) to refresh the preview.
3. Review the destination and conflicts before restoring. **Restoring can overwrite existing files.** The plugin asks for confirmation when conflicts are present and backs up those files before overwriting them. Check the rollback message if a restore fails.

If archive entries or destination conflicts change during the final check, the plugin stops before writing. Refresh the preview and review the changes. If rollback is incomplete, check the original files in the folder shown in the message.

Press `Enter` for the primary action shown in the footer or `⌘K` (`Ctrl+K` on Windows) to see the actions available at the current step.
