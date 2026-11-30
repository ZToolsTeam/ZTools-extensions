# Codec

Compute text hashes, encode/decode Base64, URL, Unicode, and Hex strings, encrypt/decrypt with AES, compute HMAC signatures, and batch generate UUIDs.

## Usage

- Commands: Base64 Encode/Decode (`base64`), URL Encode/Decode (`urlencode`, `urldecode`), MD5 / SHA Hash (`md5`, `sha256`, `hash`), AES Encrypt/Decrypt (`aes`), HMAC Sign (`hmac`), Unicode Encode/Decode (`unicode`), Hex Encode/Decode (`hex`), and Batch Generate UUID (`uuid`, `guid`).
- In Hash mode, typing text updates MD5 (32-char uppercase/lowercase, 16-char), SHA-1, SHA-256, SHA-512, Base64, and URL-encoded results in real time. Use the dropdown next to the search box to switch to Base64, URL, Unicode, or Hex encode/decode modes.
- `Enter` copies the selected result; `⌘/Ctrl+K` opens the action panel to enter AES encryption/decryption, HMAC calculation (`SHA-256`, `SHA-512`, `SHA-1`, `MD5`), and batch UUID generation. Inside forms, press `⌘/Ctrl+Enter` to run encrypt/decrypt or copy the HMAC result.
- AES uses AES-256-CBC: the key is the SHA-256 digest of the passphrase; the IV uses the MD5 digest of the IV input if provided, or the first 16 bytes of the key if left blank (so the same passphrase and plaintext produce identical ciphertext each time); ciphertext is Base64-encoded. CBC mode does not verify ciphertext integrity; external tools must handle the passphrase and IV identically to interoperate.
- Base64 mode shows both encoded and decoded results; decoding supports standard and URL-safe Base64 and requires valid UTF-8 text output. Hex encodes/decodes as UTF-8. Invalid inputs display the error reason.
- Generates 1 to 1,000 UUIDs at a time using the system cryptographically secure random number generator.

## Platforms & Requirements

- Supported: Windows, macOS
- Built into the client; no separate installation required.

## Network & Data

- Works offline; data stays on your local device.
