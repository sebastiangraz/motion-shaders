# Mesh Gradient

Animated two-colour mesh gradient with drifting blobs, domain warp and grain. First extracted from [doticon's `Shader.tsx`](https://github.com/sebastiangraz/doticon/blob/e3b1ded7bb6d289caf109135ec55c616c221e74e/src/components/Shader/Shader.tsx), now on the newer copy from hatchet-marketing.

https://sebastiangraz.github.io/mesh-gradient/ · part of the [Shader Collection](https://sebastiangraz.github.io/shader-collection/)

```sh
npm install
npm run dev
```

`src/Shader.tsx` is the React component; the shader itself (WGSL, `SHADER_TUNING` defaults, colour handling) is in `src/meshGradient.ts`. The two mesh colours, a background colour, speed and a `tuning` override are props, and all of them apply live. `speed` is one cycle of the animation, which loops seamlessly. The demo's panel (`src/tuning.tsx`) edits the key values; `src/Color.tsx` is a stand-in colour field until grUI has one.

It draws with WebGPU only (current Chrome), through `src/gpu/`: a shared device, WGSL structs laid out from TypeScript, full-screen fragment passes, compute kernels, canvas and texture targets, and readback, for later shaders with several passes.

## Video export (dev only)

`npm run dev` adds an Export section to the panel. It renders whole cycles offscreen at full float precision, packs each frame to 10-bit RGB on the GPU, and streams the frames through the dev server (`vite/videoExport.ts`) to a local ffmpeg, which writes them to `exports/` in the chosen format:

| Format | For | Quality (typical frame) | 1920 × 1080, 60 fps |
|---|---|---|---|
| ProRes 4444 XQ (`.mov`) | Editing: 10-bit 4:4:4 | about 50 dB; the loss is in the finest grain | about 1 Gbit/s |
| H.264 (`.mp4`) | Anything that plays video: 8-bit 4:2:0, High profile | about 40 dB; 4:2:0 alone caps it at 43.5 | about 150 Mbit/s |
| PNG sequence (16-bit) | Lossless frames, in a folder as `frame_00000.png`, … | identical to what was rendered | about 7.7 MB a frame |

The same ffmpeg run decodes what it wrote and measures every frame's PSNR against the frame that was sent. The export reports the worst frame, and its check fails if any frame is below the format's bar: 45 dB for ProRes, 35 dB for H.264, and identical for PNG. All three are tagged Rec. 709 primaries with the sRGB transfer curve. Next to each export, a `.json` file records the settings it was rendered from (props, full tuning, parsed colours, frames per cycle, commit) and the check's results, so any clip can be rendered again, in any format.

ffmpeg 7 or newer, with libx264, must be on `PATH`, or set `FFMPEG` to its path; the export refuses an older one. There is no alpha, so a see-through `background` comes out over black.
