# Selection Translator & Naming

Cross-platform global hotkey selection translation with a lightweight cursor popup, multi-engine Chinese-English translation (offline glossary, online translation, and AI BYOK / local models), and variable naming (`camelCase` / `snake_case` / `CONSTANT_CASE`).

## Usage

- **Global Selection Translate**: Bind a global shortcut to **Translate Selection** (`translate-selection`). Select text in any app and press the shortcut to capture the selection (without losing your existing clipboard content) and display a compact translation popup near your cursor.
- **Workbench & Naming**: Open the plugin to type, translate clipboard text, switch engine modes (`Auto / Online / AI / Offline`), and copy `camelCase`, `snake_case`, or `CONSTANT_CASE` identifiers.

## Platform & Requirements

- Supported: Windows, macOS.

## Network & Data

- Offline mode makes no network requests.
- Auto / Online / AI modes query either the public translation endpoint (`api.mymemory.translated.net`) or your configured OpenAI-compatible AI / local model endpoint when a term is not found in the local glossary.
