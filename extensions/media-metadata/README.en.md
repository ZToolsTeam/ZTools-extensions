# EXIF & Media Privacy Scrubber

Read photo, audio, and video metadata locally, strip location and other tags from photos, and save a new copy while leaving the original file untouched.

## Usage

- Commands: `exif` (`photo metadata`, `strip exif`, `remove gps`), `clean gps` (`remove location`, `strip gps`), and `video info` (`audio info`, `codec info`, `framerate`); the last command only inspects parameters and does not perform scrubbing.
- Click "Select File" to choose JPEG, PNG, or HEIC / HEIF photos, or MP4, MOV, MP3, M4A, WAV, or FLAC audio/video files. The list shows file type, size, and whether location tags are detected.
- Choose one of two cleaning modes:
  - Location and related auxiliary metadata: removes GPS coordinates along with XMP, IPTC, MakerNotes, and other fields that may contain location copies, while preserving standard EXIF shooting parameters;
  - EXIF / XMP / IPTC: removes camera shooting, author, and related metadata while preserving display parameters such as orientation and color profile.
- On a photo, press `Enter` to clean and choose where to save the new copy, or `Cmd/Ctrl+Enter` to view all raw parameters read from the file; audio and video files support metadata inspection only.
- Before saving, the plugin verifies that image data and display parameters are unchanged and that location tags are removed; if any check fails, saving is aborted. The new copy must use the same extension type as the original photo and cannot overwrite the original file; if you select another existing file, it is overwritten only after confirming replacement in the system save dialog. Maximum file size is 16 MiB (audio and video files are subject to the same limit, so larger videos cannot be read).
- Does not process visual image content, filenames, or personal information appearing in text within an image; undetected fields do not guarantee absence from the file.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools 1.1.8.5 or later.

## Network & Data

- Works offline; data stays strictly on your local device.
