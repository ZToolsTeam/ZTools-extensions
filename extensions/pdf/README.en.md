# PDF Toolbox

An offline workbench for local PDF documents supporting inspection and text extraction, merging, page-range splitting, reordering, rotation, compression, password encryption/decryption, text watermarking, rendering pages to PNG/JPEG images, and combining multiple images into a PDF. All outputs are written to new files without overwriting originals.

## Usage

- **Import Files**: Add PDF files (or `PNG / JPG / JPEG / WebP / BMP` images when building a PDF from images) via **Select File**, **Select Folder**, or drag and drop.
- **11 Core PDF Operations**:
  - **Inspect & Extract Text**: Read page count, encryption status, title/author metadata, and full text (supports entering a password for encrypted PDFs), with a one-click **Copy Extracted Text** action.
  - **Merge & Split**: Merge 2 or more PDFs in queue order, or split by page ranges (e.g. `1-3,4-6`).
  - **Reorder & Rotate**: Reorder pages with a custom sequence (e.g. `3,1,2`), or rotate clockwise by 90° / 180° / 270°.
  - **Compress, Encrypt & Decrypt**: Optimize with linearization and stream recompression; protect with open/owner passwords, or remove encryption with the original password.
  - **Add Text Watermark**: Stamp custom text across pages with configurable opacity (0.05–1).
  - **PDF to Images & Images to PDF**: Render pages to `PNG` or `JPEG` at `150 / 200 / 300 DPI` into a dedicated output folder, or combine multiple images into a single PDF.
- **On-Demand Engine & Cancellation**: Inspection, rendering, watermarking, and images-to-PDF run directly in the client's isolated worker; structural transforms (merge, split, reorder, rotate, compress, encrypt/decrypt) use the `qpdf` extension—click **Prepare PDF Engine** when prompted on first use. Running tasks can be canceled at any time.
- **Shortcuts**: `Ctrl+O` select files, `Ctrl+Shift+O` select folder, `Ctrl+A` select/deselect all, `Ctrl+Backspace` remove from queue, `Ctrl+Shift+Backspace` clear queue (without touching disk files), `Ctrl+K` open the action panel.
- **Output & Scope**: Outputs use `<original>_<operation>_<timestamp>` naming and never overwrite source files. This is a **pure PDF toolbox and does not convert between PDF and Word / Excel / PPT (Office) formats**.

## Platforms & Requirements

- Supported: Windows only (requires ZTools client `>= 1.3.0.4`).
- Structural transforms rely on the client's on-demand `qpdf` component; no manual installation is required.

## Network & Data

- All PDF parsing, rendering, and processing run offline on your device; no documents are uploaded.
- Network access is only used when downloading the PDF engine component on first use.
