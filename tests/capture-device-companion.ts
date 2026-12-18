import { appendFileSync } from "node:fs";
import { requireHostAdapter } from "./headless-device";

await import("../src/authoring/preload");
const { setupGlobals } = await import("@dylanebert/shallot/webgpu");
await setupGlobals();
const requestDevice = GPUAdapter.prototype.requestDevice;
GPUAdapter.prototype.requestDevice = async function (descriptor) {
    const device = await requestDevice.call(this, descriptor);
    const info = device.adapterInfo;
    const identity = [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(" ");
    const adapter = { class: info.isFallbackAdapter ? "fallback" : "real", identity };
    try {
        requireHostAdapter(process.env.KEXEDIT_CAPTURE_ADAPTER!, adapter);
        appendFileSync(process.env.KEXEDIT_CAPTURE_DEVICE_LOG!, JSON.stringify({
            adapter, features: [...device.features], limits: {
                maxBindGroups: device.limits.maxBindGroups,
                maxStorageBuffersPerShaderStage: device.limits.maxStorageBuffersPerShaderStage,
            }, backend: (info as GPUAdapterInfo & { backend?: string }).backend ?? "not exposed",
        }) + "\n");
        return device;
    } catch (error) {
        device.destroy();
        throw error;
    }
};
await import("../src/authoring/presentation-companion");
