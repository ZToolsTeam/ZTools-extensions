# 2FA Authenticator

Generate two-factor authentication one-time passwords (TOTP) per RFC 6238 with automatic countdown refresh and quick copy.

## Usage

- **Command**: 2FA Authenticator (keywords such as `2fa`, `totp`, `otp`, `authenticator`).
- **Adding Accounts**: Select "Add 2FA Account" in the action panel (or press `Enter` when no accounts exist yet), enter a name and Base32 secret, or paste an `otpauth://totp/...` URI to auto-fill all fields. Supports 6/8 digits, 30/60s periods, and SHA1/SHA256/SHA512; URIs specifying 7 digits or custom periods (1–300 seconds) are also accepted, while unsupported digits, periods, or algorithms report an error instead of silently falling back to defaults. HOTP (counter-based) URIs and QR code image scanning are not supported.
- **Codes & Actions**: The list shows each account's current code and remaining seconds. Press `Enter` to copy the code (recalculated at the exact moment of copy), or `⌘/Ctrl+K` to open the action panel (copy Base32 secret, add account, delete account, etc.). Copying a secret requires confirmation because it places the plaintext secret on the clipboard where clipboard history tools may record it. TOTP relies on your system clock—if clock skew exceeds one period, codes will be rejected; enable automatic time sync in your system settings.
- **Deletion**: Deleting an account requires confirmation and cannot be undone. Accounts cannot be edited in place; delete and re-add to make changes.

## Platforms & Requirements

- Supported: Windows, macOS
- Built into the client; no separate installation required.

## Network & Data

- Offline only; all data stays on your device.
- Accounts and secrets are stored in the client's system encrypted storage. If encrypted storage is unavailable, legacy plaintext accounts are shown read-only while adding and deleting are disabled. Legacy plaintext accounts are automatically migrated to encrypted storage on open, and plaintext records are removed once migration succeeds.
