let current: Promise<GPUDevice> | undefined;

/**
 * The page's GPU device, requested once and shared by every shader. After the device is lost
 * (GPU reset, driver update) the next call requests a new one; `device.lost` tells its users.
 */
export const getDevice = (): Promise<GPUDevice> => (current ??= request());

const request = async () => {
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error("No WebGPU adapter");
    const device = await adapter.requestDevice();
    void device.lost.then((info) => {
      current = undefined;
      if (info.reason !== "destroyed") {
        console.error(`[gpu] device lost: ${info.message}`);
      }
    });
    return device;
  } catch (error) {
    current = undefined;
    throw error;
  }
};
