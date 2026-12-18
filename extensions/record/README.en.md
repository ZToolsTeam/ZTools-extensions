# Screen Recorder

Capture full screen, a specific window, or a custom region as MP4, WebM, or animated GIF via ZTools host thin primitives (`media.capture` / `media.probe` / `media.transcode`). Supports system audio loopback and microphone recording with zero local PATH dependencies (signed media engine is provisioned on demand).

## Highlights & Workflow

- **Three Capture Modes**: Full Screen, Specific Window, and Custom Region. Switching to Specific Window automatically refreshes the live capturable window list.
- **Screen Selection -> Persistent Frame -> Floating Control Bar**:
  - Click **Start Recording** (or press `Ctrl+Shift+R`) to launch the interactive capture flow;
  - In Custom Region mode, the host opens the screen selection overlay and enters an armed state where you can adjust the region or toggle audio sources before recording begins;
  - Configurable **Hide ZTools Window While Recording** (enabled by default) and **Countdown Before Start** (`0s` off / `3s` / `5s`), both persisted automatically;
  - During recording, a persistent capture frame and an independent floating control bar stay accessible for **Pause / Resume / Finish & Save / Cancel**.
- **Shortcuts & Hotkeys**:
  - In-plugin toggle: `Ctrl+Shift+R` (start when idle, cancel during overlay/countdown, finish & save while recording/paused);
  - Overlay & live capture controls: press `Esc` to cancel selection/armed overlay; use the floating control bar or host global recording hotkeys to pause/resume, finish, or cancel anytime;
  - Recordings list: `Enter` to open, `Ctrl+Enter` to reveal in folder, `Ctrl+K` for the Action Panel (probe media metadata, transcode to MP4/WebM/GIF, trim & export, copy file path).
- **Completion Feedback**: Finishing a recording refreshes the recordings list and shows a toast notification with **Open** and **Reveal in Folder** quick actions.
- **Mouse Effects in Recordings**: Choose **Off / Click effects only / Highlight + click effects** (default: highlight + click effects, remembered automatically). When enabled, the recorded video shows a soft highlight following the cursor plus effects for single click, double click, right click, and press-and-drag. Effects appear only in the recorded video and do not affect what you see on screen. The option is shown only when the client supports it; if the effects cannot be applied to a recording, the reason is shown once and recording continues normally.

## Platforms & Requirements

- Supported: Windows only (requires ZTools `1.3.2.0` or later).
- If the media engine is not provisioned yet, starting a recording or clicking **Prepare Media Engine** downloads and verifies the signed runtime before capturing.
- On the first recording, authorize a writable save folder via the folder picker; it is remembered for future sessions.

## Network & Data

- Network access is used only when provisioning the signed media engine on demand. All recording, probing, and transcoding runs strictly locally.
