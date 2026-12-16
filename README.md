# Mesh Gradient

Animated two-colour mesh gradient with drifting blobs, domain warp and grain. First extracted from [doticon's `Shader.tsx`](https://github.com/sebastiangraz/doticon/blob/e3b1ded7bb6d289caf109135ec55c616c221e74e/src/components/Shader/Shader.tsx), now on the newer copy from hatchet-marketing.

https://sebastiangraz.github.io/mesh-gradient/ · part of the [Shader Collection](https://sebastiangraz.github.io/shader-collection/)

```sh
npm install
npm run dev
```

`src/Shader.tsx` holds the shader as a React component. Its defaults live in `SHADER_TUNING`; the two mesh colours, a background colour, speed and a `tuning` override are props, and all of them apply live. The demo's panel (`src/tuning.tsx`) edits the key values; `src/Color.tsx` is a stand-in colour field until grUI has one.
