# Password Vault

Encrypt and store account passwords, API keys, server passwords, and software license keys locally; automatically clears copied secrets from the clipboard after 30 seconds.

## Usage

- Commands: `password vault` (`vault`, `passwords`, `1password`, `keepass`) and `password generator` (`random password`, `generate password`). The password generator does not require unlocking—it directly lists 16-, 20-, and 32-character options (`Enter` to copy, `Cmd/Ctrl+R` to regenerate), and asks for the master password only when you choose "Save to Vault...", prefilling the selected password into a new entry.
- On first use, set a master password of at least 8 characters; you will need to enter it to unlock the vault each time afterward. The master password is never stored and cannot be recovered if forgotten.
- Keys are derived via PBKDF2-SHA256 (600,000 iterations), and all entries are encrypted with AES-256-GCM before being saved locally. Entries are organized into four categories: Websites & Apps, API Keys & Tokens, Servers & Databases, and Software Licenses & Notes. Filter by category or search by title, username, URL, or notes.
- On an entry: `Enter` copies the password, `Cmd/Ctrl+Enter` copies the username (or toggles plaintext visibility if no username is set), `Cmd/Ctrl+E` shows or hides plaintext password and notes (notes are hidden in the list by default), `Cmd/Ctrl+G` generates and copies a 20-character random password, `Cmd/Ctrl+Backspace` deletes the entry (requires confirmation and cannot be undone), and `Cmd/Ctrl+K` opens the action panel (Edit, etc.).
- Copied passwords and generated random passwords are automatically cleared from the clipboard by ZTools after 30 seconds and excluded from clipboard history; copied usernames are not auto-cleared.
- Click "Lock Now" at the top to purge the master password and decrypted entries from memory.
- Quick-generated 20-character passwords inside the vault include uppercase/lowercase letters, digits, and symbols while excluding visually ambiguous characters such as `0`, `O`, `1`, `l`, and `I`.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools 1.1.8.5 or later.

## Network & Data

- Works offline; the vault is stored strictly on your local device in encrypted form.
