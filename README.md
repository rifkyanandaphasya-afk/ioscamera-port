# Kamera (React + TypeScript)

Web rewrite of the imported Android `ioscamera-port` app built with React, TypeScript, Vite, and Tailwind CSS.

## Ported Features
- Live camera viewfinder via WebRTC (`getUserMedia`) with front/back camera switching and multi-input detection
- Shooting modes: `VIDEO`, `CINEMA`, `FOTO`, and `POTRET` (software radial bokeh)
- Aspect ratios (`4:3`, `16:9`, `1:1`) and video quality/FPS options (`HD·30`, `FHD·30`, `FHD·60`, `4K·30`, `4K·60`, `CINE·24`, `CINE·30`)
- Flash / torch control, countdown timer (`0`, `3`, `10` s), rule-of-thirds grid overlay, and shutter/record sound effects (Web Audio API)
- Tap-to-focus ring, pinch-to-zoom / wheel zoom, smooth animated zoom bar, and freeze-frame transition on lens/mode switch
- Software image processing pipeline ported from Kotlin:
  - `Tone`: iOS (warm S-curve, skin-protected vibrance), VIVID, and Cinema (lifted blacks, teal & orange)
  - `Enhancer`: local contrast grid, shadow lift, night gamma curve, and coring sharpening (`AI`)
  - `Stacker`: multi-frame alignment and ghost-rejection merge for `HDR+` (6 frames) and `NIGHT` (8 frames)
  - `Steady`: gyroscope motion stabilization monitor (`DeviceMotionEvent`)
  - `ESR`: software pixel-budget detail upscaler with matching blend ratios (`ESR-C` / `ESR-T`)
- `LIVE` Photo capture (still photo + companion motion clip)
- Real-time canvas LUT recording for `CINEMA` and toned `VIDEO` captures
- `INFO` hardware/capability inspection dialog and built-in session gallery viewer (with download, Live Photo playback, and delete)

## Development
```bash
npm install
npm run dev
```
App runs on `http://0.0.0.0:3000`.
