# SQLite Viewer

Open SQLite database files chosen, dropped, or imported from a folder to inspect table names, row counts, columns, and records in read-only mode, and export rows as text to the clipboard.

## Usage

- Command: `SQLite Viewer` (`sqlite`, `sqlite viewer`, `db viewer`, `open sqlite`, `browse db`).
- Opens with an empty list. Import `.db`, `.sqlite`, `.sqlite3`, or `.db3` files—or folders containing them—via the top "Select Files" / "Select Folder" buttons (or `Ctrl+O` / `Ctrl+Shift+O`), drag-and-drop, or paste; switch between multiple databases using the top dropdown. Use `Ctrl+Backspace` to remove the current database from the list (without deleting disk files) or `Ctrl+Shift+Backspace` to clear the list. When reading fails, the status bar and empty state accurately show the reason.
- The left pane lists all tables and views along with row counts and columns; selecting a table displays its first 50 rows on the right. No rows are checked on open; when nothing is checked, exporting includes all rows currently listed.
- Select rows and press `Enter` to export as JSON, `Ctrl+Enter` to export as SQL `INSERT` statements, or `Ctrl+K` to export as CSV or reveal the database file in File Explorer; press `Ctrl+Enter` on a table row in the left pane to export as JSON. Exported text is copied to the clipboard, with failure reasons shown if copying fails.
- Exports contain raw field values: JSON as an array of objects, CSV with column names in the first row, and SQL `INSERT` with explicit table and column names; binary fields are exported as hexadecimal text. Only the loaded first 50 rows are included, not the entire table.
- Read-only: does not execute write queries or maintenance statements such as `VACUUM`, and never modifies database files. Reads the main database file directly, so recent writes from other running programs may not appear immediately.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Offline only; no data is saved.
