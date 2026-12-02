# Text Snippets

Save frequently used text templates (billing info, addresses, replies, code snippets, etc.) and paste them directly into the active input field or copy them, with support for date, time, and clipboard variables.

## Usage

- Commands: `snippets` (also `templates`, `quick text`, `canned replies`); open by category: `billing info`, `shipping address`; create new: `add snippet` / `new snippet`.
- The list starts empty. Use "New Snippet" at the top to add a title, category (General Snippets, Invoice & Billing Info, Addresses & Contacts, Customer Support & Business Replies, Development & Code Snippets), optional trigger abbreviation, and content.
- Supported variables in content: `{date}` (YYYY-MM-DD), `{time}` (HH:mm:ss), `{datetime}`, and `{clipboard}` (current clipboard text, up to 32,768 characters). Legacy `{cursor}` tokens in existing snippets are removed and do not move the cursor, so it is no longer listed in the creation form.
- Select a snippet and press `Enter` to paste it into the previous input field, `⌘/Ctrl+Enter` to copy the resolved text, `⌘/Ctrl+E` to edit, and `⌘/Ctrl+Backspace` to delete (requires confirmation and cannot be undone; when the search box contains text, this shortcut deletes text in the input box instead).
- Trigger abbreviations are used only for searching within the list and do not auto-expand in other applications.
- On macOS, automatic pasting requires granting ZTools Accessibility permission in "System Settings > Privacy & Security > Accessibility"; otherwise pasting reports a failure.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools client 1.1.8.3 or later.

## Network & Data

- Offline only; data is stored locally only.
