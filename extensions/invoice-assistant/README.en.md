# Invoice Assistant

Import PDF, OFD, XML, JPG, or PNG electronic invoices via "Select Files", "Select Folder", or drag-and-drop / paste (folders scan recursively up to 5 levels and 500 files per run, automatically skipping previous `ZTools_Reimbursement_Export` folders). Extracts invoice number, issue date, seller, buyer, total amount, and tax amount, checks for duplicate invoice numbers and buyer header anomalies, and exports reimbursement summaries.

## Usage

- **Commands**: Summarize e-invoices and export reimbursement spreadsheets (`invoice`, `reimbursement`, `expense report`, `invoice summary`), copy e-invoices with standardized template filenames (`rename invoice`, `invoice archive`), and filter travel, transport, and hotel invoices (`travel invoice`, `hotel invoice`, `transport receipt`).
- **Import**: Use "Select Files" (`Ctrl+O`), "Select Folder" (`Ctrl+Shift+O`), or drag-and-drop / paste invoice files and folders directly in the top bar or empty state; files are parsed in batches of up to 50.
- **Verification & Completeness**: Unrecognized fields are marked "Unrecognized", and invoices whose issue date matches today are marked "Needs Review". Such invoices cannot be checked for export until you press `Ctrl+I` to complete or verify their details in the form.
- **Duplicate & Header Checks**: An invoice whose number matches an earlier invoice in the list is marked as a duplicate and cannot be checked. If the buyer name contains "个人", "先生", "女士", or contains no Chinese characters, it is flagged as a header anomaly and unchecked by default.
- **Naming Templates**: Select one of 4 filename templates on the right of the search bar (combining category, date, seller, amount, and invoice number).
- **Shortcuts**:
  - `Enter`: Generate reimbursement archive—copies template-renamed invoice files and exports a reimbursement summary CSV (if fields are incomplete, `Enter` opens the completion form first).
  - `Ctrl+Enter`: Copy reimbursement details of checked invoices (tab-separated for pasting into spreadsheets).
  - `Ctrl+E`: Export only the reimbursement summary CSV.
  - `Ctrl+T`: Cycle expense category.
  - `Ctrl+Shift+C`: Copy current invoice details.
  - `Ctrl+L`: Reveal original invoice in File Explorer.
  - `Ctrl+Backspace`: Remove from list (does not delete the original file).
  - `Ctrl+Shift+Backspace`: Clear list.
  - `Ctrl+A`: Select / deselect all.
  - `Delete`: Move original invoice file to Recycle Bin (requires confirmation).
  - `Ctrl+K`: Open the action panel.
- **Export Output**: Each export creates `ZTools_Reimbursement_Export\报销归档_<timestamp>` inside the first invoice's parent directory and writes both renamed copies and the CSV there. Original invoices are never modified; duplicate filenames in the same batch get `_2`, `_3`, etc. appended.
- **Error Reporting**: When some files fail to read or parse, the failure count is shown and "Failed Files" on the left lets you copy the failed file paths and error reasons.

## Platforms & Requirements

- Supported: Windows only
- Built into the client; no separate installation required.
- Windows implementation is pending physical-device verification.

## Network & Data

- Offline only; all data stays on your device.
