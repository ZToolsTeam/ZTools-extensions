# Offline Translator & Naming

Send typed or pasted text to the client's translation API and generate `camelCase` and `snake_case` variable names.

## Usage

- Commands: `translate` (keywords such as `translator`, `en to zh`, `zh to en`), `dictionary` (`lookup`, `define`, `word`), and `variable naming` (`code naming`, `camelcase`, `snake_case`). The first two commands open the same view; `variable naming` uses `camelCase` as the title and primary action.
- Typing or pasting text in the input box translates immediately: input containing Chinese is translated to English, and everything else is translated to Chinese (no other language options are available). When the input box is empty, only an input prompt is shown.
- Each translation displays a result row, with the right pane showing the translation, original text, and English `camelCase` and `snake_case` forms.
- Press `Enter` to copy the translation, `Ctrl+Enter` to copy both original and translated text, or `Ctrl+K` to open the action panel (including copying `camelCase` and `snake_case` variable names). "Translate Clipboard" in the toolbar fills the input box from the clipboard and translates it. In `variable naming`, `Enter` copies `camelCase` and `Ctrl+Enter` copies `snake_case`; English input is converted directly without translation.
- The translation API currently queries only the client's built-in offline dictionary, which contains a limited set of common Chinese/English words and office phrases. When an entry is missing or the API errors, the list shows "Unable to translate" along with the reason returned by the client, rather than displaying stale translations.
- Recent translation history (up to 15 entries) appears below the list; history is kept in memory by the client and cleared when the client restarts, and cannot be cleared inside the plugin.

## Platforms & Requirements

- Supported: Windows only
- Built into the client; no separate installation required.

## Network & Data

- Offline only: translation runs through the client's translation API, which currently uses only the local offline dictionary and sends nothing to any online translation service.
