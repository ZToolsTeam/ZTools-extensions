# Screen Recorder

Record the entire desktop (all monitors) as an MP4 video or animated GIF with selectable frame rate. Does not record audio; requires local `ffmpeg`.

## Usage

- Command: `Screen Recorder` (main plugin command).
- Choose the frame rate (15 / 30 / 60 FPS) and output format (MP4 / GIF) on the left, then click "Start Recording" at the top or press `Ctrl+Shift+R` to start; click again or press `Ctrl+Shift+R` to stop and save.
- Records the entire desktop only—regional or single-window recording is not supported, and neither system audio nor microphone audio is recorded.
- A second recording cannot start while one is already in progress; starting fails with an error if `ffmpeg` is not installed locally or cannot be invoked directly from the command line.
- Recording continues after leaving the plugin view; reopening the plugin shows "Recording" so you can stop and save there. Exiting ZTools stops any active recording and saves the file.
- Recordings are saved to `ZTools_Recordings` inside your system Videos folder and listed on the right in reverse chronological order: `Enter` opens the file, `Ctrl+Enter` reveals it in folder, and `Ctrl+K` opens the action panel (including Copy File Path).

## Platforms & Requirements

- Supported: Windows only
- Windows implementation is pending real-device verification.

## Network & Data

- Works offline; data stays strictly on your local device.
