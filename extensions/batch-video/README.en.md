# Batch Video Transcoder

Batch convert videos (`MP4 / MKV / MOV / WebM`), create GIF animations, or extract audio (`MP3 / AAC / FLAC / WAV / OGG`) with configurable codec, bitrate, frame rate, proportional scaling, time trimming, image watermarking, and live cancellation. Results are saved as new files beside the originals without overwriting source files.

## Usage

- **Import Files**: Add `MP4 / MKV / MOV / AVI / FLV / WebM / WMV / TS / M4V` files via **Select File** or **Select Folder** (scans up to 5 levels deep and up to 500 files per batch, automatically skipping `*_ztools` outputs), or drag and drop / paste into the window. Resolution, codec, frame rate, duration, and file size are probed automatically on import.
- **Three Processing Modes**:
  - **Convert Video**: Output `MP4 / MKV / MOV / WebM` with selectable video codec (Auto / H.264 / H.265 / VP9 / AV1 / Copy video stream), bitrate (Auto / 1500 / 3000 / 6000 / 12000 kbps), mute/strip audio toggle, frame rate (Original / 15 / 24 / 30 / 60 FPS), proportional width scaling (Original / 1920 / 1280 / 854 px), start/end time trimming, and image watermarking (`PNG / JPG / JPEG / WebP` at 5 positions).
  - **Convert to GIF**: Configure frame rate, proportional scaling, and time trimming.
  - **Extract Audio**: Export `MP3 / AAC / FLAC / WAV / OGG` with optional time trimming.
  - **Optional Extensions**: When the client runtime advertises `geometry` or `speed` extensions, rotation, flipping, region cropping, and playback speed (0.5x–2.0x) controls are enabled automatically.
- **Engine Provisioning & Task Control**: Powered by the client's `media.probe` and `media.transcode` capabilities—no manual third-party tool installation is required. If the media engine is not yet installed, click **Download Video Engine** as prompted. Live percentage progress is displayed during transcoding, and active/queued tasks can be canceled at any time.
- **Shortcuts & Action Panel**: `Ctrl+O` select files, `Ctrl+Shift+O` select folder, `Ctrl+Enter` reveal output or source file in File Explorer, `Ctrl+A` select/deselect all, `Ctrl+Backspace` remove from queue, `Ctrl+Shift+Backspace` clear queue (without touching disk files), `Ctrl+K` open the action panel (process current file only, re-probe metadata, pick/clear watermark, copy output path, cancel task).
- **Output Naming**: Output files are written beside the source as `<original>_ztools.<ext>`. Existing filenames receive an incremental suffix or timestamp so source and prior output files are never overwritten.

## Platforms & Requirements

- Supported: Windows only (requires ZTools client `>= 1.3.0.0`).
- Relies on the client's on-demand media engine; manual `ffmpeg` setup is not needed.

## Network & Data

- All probing and transcoding run locally offline; no video files or metadata are uploaded.
- Network access is only used when downloading the media engine component on first use.
