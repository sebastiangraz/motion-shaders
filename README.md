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

`npm run dev` adds an Export section to the panel. It renders whole cycles offscreen at full float precision, packs each frame to 10-bit RGB on the GPU, and streams the frames through the dev server (`vite/videoExport.ts`) to a local ffmpeg. ffmpeg writes ProRes 4444 XQ (10-bit 4:4:4, tagged Rec. 709 / sRGB) to a `.mov` in `exports/`, which editors read directly.

ProRes is not lossless, so the same ffmpeg run decodes what it wrote and measures every frame's PSNR against the frame that was sent. The export reports the worst frame and fails its check if any frame is below 45 dB; a typical frame is about 50 dB, with the loss in the finest grain. Next to each video, a `.json` file records the settings it was rendered from (props, full tuning, parsed colours, frames per cycle, commit) and the check's results, so any clip can be rendered again, in any format.

ffmpeg 7 or newer must be on `PATH`, or set `FFMPEG` to its path; the export refuses an older one. The video has no alpha, so a see-through `background` comes out over black. Files run at about 1 Gbit/s at 1920 × 1080, 60 fps: one 20 s cycle is about 2.5 GB.
