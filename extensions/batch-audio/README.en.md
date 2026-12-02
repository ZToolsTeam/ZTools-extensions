# Batch Audio Converter

Select files, select a folder, or drag and drop audio files to convert checked tracks to the selected format using your local `ffmpeg`.

## Usage

- Command: Search for "Batch Audio Converter" in the launcher to open.
- Import via **Select File**, **Select Folder**, or dragging and dropping audio files or folders. Supports mp3, flac, wav, aac, m4a, ogg, wma, opus, and aiff formats (folders scan up to 5 levels deep, up to 500 tracks per batch).
- Select MP3, FLAC, WAV, AAC, M4A, or OGG under "Output Format" on the right. Conversion uses `ffmpeg`'s default encoding parameters; bitrate and compression level labels shown in the options (such as `320k` or `Level 8`) do not take effect.
- Merge mode (`BatchMergeAudio`) supports up to 100 files and a total size of up to 2 GiB per batch.
- `Enter`: Convert all checked files after confirmation; `Ctrl+Enter`: Reveal file in File Explorer; `Ctrl+O`: Select files; `Ctrl+Shift+O`: Select folder; `Ctrl+Backspace`: Remove from list; `Ctrl+Shift+Backspace`: Clear list (without touching files on disk); `Ctrl+K`: Open the action panel to process only the current file.
- Output files are named `<original_name>_processed.<format>` and saved in the same folder as the source file without modifying the original. Existing output files with the same name are overwritten, and partial output files are deleted if conversion fails.
- Currently performs format conversion only: processing modes in the top dropdown (loudness normalization, volume gain, silence trimming, head/tail trimming, fade in/out, equalizer, dynamic compression, noise reduction, merge, tag writing), as well as quality tiers, loudness standards, sample rate, silence trimming, and spectral noise reduction settings do not take effect; selecting "Merge" also converts each file individually.
- Requires `ffmpeg` to be installed locally and available on the command line; if `ffmpeg` cannot be found, it displays "ffmpeg not detected on this machine". Converting a single file times out and reports an error after 60 seconds.

## Platforms & Requirements

- Supported: Windows only

## Network & Data

- Works offline; data stays on your local device.
