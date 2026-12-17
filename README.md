# Motion Shaders

Animated WebGPU shaders with a live control panel and video export. The panel's Shader list switches between styles; each has its own settings, and all of them share the canvas and the export.

- **Mesh Gradient**: an animated two-colour mesh gradient with drifting blobs, domain warp and grain. First extracted from [doticon's `Shader.tsx`](https://github.com/sebastiangraz/doticon/blob/e3b1ded7bb6d289caf109135ec55c616c221e74e/src/components/Shader/Shader.tsx), now on the newer copy from hatchet-marketing.
- **Glass Bubbles**: clear oil drops floating on water over a gradient backdrop (2–6 stops, linear or radial). The drops have no colour of their own: each is a lens that shows the backdrop, flat in the middle with a curved rim that bends the view (small drops are domes and show it upside down), with a dark line on every outline and a bright meniscus round it. The rim's curvature eases in and out like a squircle's corner (Smoothing), and smooth noise bends the outlines so the drops aren't perfect circles (Noise, Noise scale). Every blend is Gaussian: the pixel filter, the edges and the rounding where drops meet. Big drops are packed on the CPU (`pack.ts`) with smaller generations filling the gaps; the shader finds each pixel's drop through a binned look-up.
- **Chromatography**: pigment spreading through very wet paper, as in paper chromatography, round from a drop (Sphere) or as a front climbing from one edge (Linear). The pigments (2–6 stops, centre to front) separate into bands, with a dark tide line where pigment piles up at the front. The front advances as capillary flow through paper does, its distance going as time^Spread (Washburn at 0.5), over a fixed field of the paper's unevenness: the outline's lobes and ragged edge and the bands' irregularity come from the paper, not from noise that moves. Separation lets the pigments absorbing red, green and blue lag one another, so the bands and the edge split into colours. Feathering frays the bands' boundaries and the shape's outline where paint wicks along the paper's fibres: hairs that run with the flow and a tangle of fibres at every angle, fixed to the paper like the rest (Feather size is a fibre's width). The paper has lit relief (tooth) and granulation. To loop, each cycle a new drop lands while the last bloom fades (Fade) and is washed out where the new one spreads (Wash).

https://sebastiangraz.github.io/motion-shaders/ · part of the [Shader Collection](https://sebastiangraz.github.io/shader-collection/)

```sh
npm install
npm run dev
```

## Shaders

Each style is a folder in `src/shaders/` that exports a `ShaderDefinition` (`src/shaders/types.ts`): an id and label, default settings, a renderer that draws the frame at any phase of the cycle into a canvas or a texture, and its own `Controls` for the panel. `src/shaders/index.ts` lists them. Every shader's settings include `cycle`, the seconds per loop; the animation must loop seamlessly once per cycle (frame 0 and frame 1 the same image), because the export renders whole cycles.

`src/Shader.tsx` shows whichever shader it is given on the page's canvas and applies settings live. `src/panel.tsx` has the panel and the fields that controls are built from; `src/shaders/colors.ts` resolves CSS colours for a shader's uniforms; `src/Color.tsx` is a stand-in colour field until grUI has one. The mesh gradient's WGSL and `SHADER_TUNING` defaults are in `src/shaders/mesh-gradient/meshGradient.ts`.

To add a shader, copy one of the folders, give it a new id and label, and add it to `SHADERS`.

It draws with WebGPU only (current Chrome), through `src/gpu/`: a shared device, WGSL structs laid out from TypeScript, full-screen fragment passes, compute kernels, canvas and texture targets, and readback, for later shaders with several passes.

## Video export (dev only)

`npm run dev` adds an Export section to the panel, the same for every shader. It renders whole cycles of the current shader offscreen at full float precision, packs each frame to 10-bit RGB on the GPU, and streams the frames through the dev server (`vite/videoExport.ts`) to a local ffmpeg, which writes them to `exports/` in the chosen format, named after the shader (`mesh-gradient-…`, `glass-bubbles-…`, `chromatography-…`):

| Format | For | Quality (typical frame) | 1920 × 1080, 60 fps |
|---|---|---|---|
| ProRes 4444 XQ (`.mov`) | Editing: 10-bit 4:4:4 | about 50 dB; the loss is in the finest grain | about 1 Gbit/s |
| H.264 (`.mp4`) | Anything that plays video: 8-bit 4:2:0, High profile | about 40 dB; 4:2:0 alone caps it at 43.5 | about 150 Mbit/s |
| PNG sequence (16-bit) | Lossless frames, in a folder as `frame_00000.png`, … | identical to what was rendered | about 7.7 MB a frame |

The same ffmpeg run decodes what it wrote and measures every frame's PSNR against the frame that was sent. The export reports the worst frame, and its check fails if any frame is below the format's bar: 45 dB for ProRes, 35 dB for H.264, and identical for PNG. The quality figures above are the mesh gradient's. All three are tagged Rec. 709 primaries with the sRGB transfer curve. Next to each export, a `.json` file records the settings it was rendered from (the shader, its full settings, its parsed colours, frames per cycle, commit) and the check's results, so any clip can be rendered again, in any format.

ffmpeg 7 or newer, with libx264, must be on `PATH`, or set `FFMPEG` to its path; the export refuses an older one. There is no alpha, so a see-through `background` comes out over black.
