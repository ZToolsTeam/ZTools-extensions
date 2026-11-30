# LAN File Share

Select files on your computer to add to the share list and start the client's local network sharing service so phones or PCs on the same network can open the local URL (or scan the QR code) in a browser to download them.

## Usage

- **Command**: LAN File Share (`lan-share`).
- **Service Control**: The first row represents the sharing service. Press `Enter` to start it when stopped; while running, the right pane displays the access URL and QR code, `Enter` copies the access URL, and `Ctrl+Enter` stops the service. Opening the plugin only reads status and never starts the service automatically. The service row's action panel (`Ctrl+K`) includes "Refresh Share Status".
- **Adding Files**: Click "Select Files" at the top for multi-file selection, or "Select Folder" to automatically collect up to 500 non-hidden regular files within 5 directory levels and add them in batches; dragging and dropping or pasting files and folders is also supported. If files in different subfolders share the same filename, a notice reminds you to distinguish them by size on the web page; unreadable files are skipped with a notice.
- **File Actions**: Remaining rows show shared files with their download URL and QR code on the right. `Enter` copies the download URL (available when the service is running and the file is active), `Ctrl+Enter` pauses or resumes sharing that file, `Ctrl+Backspace` removes it from the share list, and `Ctrl+Shift+Backspace` clears the share list (items are only removed from the list; original files are never deleted).
- **Network Addresses**: If your phone cannot open the primary address, additional local IP addresses are listed on the right side of the service row—try one on the same network as your phone.
- **Firewall**: On first launch of the service, Windows Firewall may ask whether to allow ZTools network access; allow it so other devices can connect.
- **Current Limitations**: The share web page supports file downloads only—uploading from a phone, sharing clipboard text, and downloading entire folders from the web page are not supported.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- The plugin only queries and updates sharing state in the client and never accesses the external internet.
- While running, the client's sharing service serves HTTP across all local network interfaces without a password, so any device on the same network can view the shared list and download those files. The service continues running after you close the plugin until you stop it in the plugin or exit ZTools—stop the service when not in use.
