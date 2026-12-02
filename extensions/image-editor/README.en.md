# Image Editor & Beautify Workbench

Parametric image editing workbench powered by host `image.inspect` and `image.process` primitives (Phase 1: Windows only).

## Highlights

- **Flexible Import**: Drop images, pick files via system dialog, or paste from clipboard; automatically inspects real dimensions, format, and size via `tool_image_inspect`.
- **Parametric Workbench**:
  - Resize (original, 1920px, 1280px, 800px, or custom width)
  - Crop (1:1, 16:9, 4:3 aspect ratios, or free pixel rect `x,y,w,h`)
  - Rotate (90 / 180 / 270 deg) and flip (horizontal / vertical / both)
  - Text watermark (text, 5 positions, opacity)
  - Rounded corners and beautify frame (radius, padding, semantic theme tokens)
- **Live Summary & Batch Queue**: Synchronized parameter summary and output queue supporting single save-as, batch folder export, and clipboard copy.
