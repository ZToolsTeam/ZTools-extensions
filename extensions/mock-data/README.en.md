# Mock Data Generator

Generate random synthetic Chinese ID numbers, Unified Social Credit Codes, bank card numbers (with check digits computed using standard algorithms), and mobile phone numbers locally for testing, as well as batch user JSON arrays.

## Usage

- Commands: `mock data` (`fake data`, `test data`, `generate mock`), `mock json` (`batch mock`, `fake users json`, `test json`); use the dropdown next to the search box to switch between "Single Items" and "Batch JSON".
- Single Items: 18-digit Chinese ID numbers (check digit per GB 11643), Unified Social Credit Codes (check digit per GB 32100), bank card numbers (Luhn check digit), 11-digit mobile phone numbers, plus names and company names; the right pane shows segment meanings and checksum algorithms.
- Batch JSON: Enter a count from 1 to 500 in the search box (default 10; invalid input prompts a notice and generates 10) to produce a user array containing ID, name, gender, age, national ID number, phone number, email (`example.com` reserved domain), company name, credit code, bank card number, address, and creation timestamp.
- For a single item, press `Enter` to copy the value or `Cmd/Ctrl+Shift+C` to copy a JSON key-value pair. To paste into the active app, press `Cmd/Ctrl+K` and choose Paste. In batch mode, `Enter` copies the selected format.
- With a result selected in either mode, press `Cmd/Ctrl+Enter` or `Cmd/Ctrl+R` to generate a new set.
- Data is randomly generated and only guarantees valid format and check digits (phone numbers, names, and company names do not have check digits); values may coincide with real numbers, individuals, or companies and are strictly for development and testing—never use them for identity verification or impersonation.

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- Works offline; data stays strictly on your local device.
