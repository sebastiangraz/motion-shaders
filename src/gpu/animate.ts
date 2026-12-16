/** Calls `frame` on every animation frame with the seconds since the last call. Returns a stop function. */
export const animate = (frame: (dt: number) => void): (() => void) => {
  let last = performance.now();
  const tick = () => {
    const now = performance.now();
    frame((now - last) / 1000);
    last = now;
    id = requestAnimationFrame(tick);
  };
  let id = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(id);
};
