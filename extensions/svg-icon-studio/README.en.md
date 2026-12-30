# SVG Preview & Optimizer

Validate and clean static SVGs locally, and export cleaned SVG, React TSX components, Vue 3 SFC components, or Data URIs.

## Usage

- Commands: `svg`, `svgo`, `icon`, `svg optimize`, `svg preview`, `svg to react`.
- With an empty list, press `Enter` to select an SVG file, or `⌘/Ctrl+Enter` to open the multiline source editor; paste or edit the source and press `⌘/Ctrl+Enter` again to validate and generate, or `Esc` to discard changes. When a result is already loaded, use "Read SVG from Clipboard" or "Edit Source" in the action panel to provide new input.
- The top of the right detail pane shows an image preview of the cleaned SVG (rendered as an image without executing scripts), followed by the code for the selected output format.
- Use the arrow keys to choose a text export format. Press `Enter` to copy or `⌘/Ctrl+Enter` to save a file. For Base64, select "Copy Base64 Data URI" on the Data URI row. The search box filters export formats only and is not used for source input, preventing loss of original line breaks.
- All formats preserve text, whitespace, IDs, and coordinate numeric precision; comments and XML declarations are removed and attribute formatting is normalized. Output size may decrease or increase, with before/after byte counts shown at the top.
- Supports common shapes, text, gradients, `clipPath`, `mask`, `pattern`, `filter`, and `#id` references pointing within the same SVG. Inline `style` supports static SVG presentation properties only; complex syntax, `!important`, custom properties, and external resource styles report an error.
- Unsupported content such as scripts, event attributes, animations, `foreignObject`, external resources, and `style` elements is stripped and listed before each exported code snippet. Cleaning may change visual appearance—inspect before use; this tool is not a general-purpose HTML/XSS sanitizer.
- Only complete, valid XML is accepted; DTD and entity definitions are not supported. Input is limited to 256 KiB, 5,000 nodes, and 64 nesting levels; duplicate IDs, missing references, and circular references stop processing.

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- Offline only; data is stored locally only.

## Development & Verification

When modifying conversion logic, run the browser and framework integration suite in addition to `tests/index.test.mjs` (requires a Node version compatible with jsdom 27, such as 22.12 or later):

```sh
npm install --prefix extensions/svg-icon-studio/tests --ignore-scripts --package-lock=false
node --test extensions/svg-icon-studio/tests/browser-cases.mjs
```

Test dependencies are used strictly for verification and are not part of the plugin runtime.
