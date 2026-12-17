export type OpenMlsWasmModule = typeof import('./wasm/openmls_wasm') & {
  __ermisWasmSha256?: string;
  __ermisWasmBytes?: ArrayBuffer;
};

const wasmModuleCache = new Map<string, Promise<OpenMlsWasmModule>>();
const wasmBytesCache = new Map<string, ArrayBuffer>();

/**
 * Returns a fresh copy of the OpenMLS WASM bytes cached by `loadOpenMlsWasm()`,
 * so Web Workers reuse the already-loaded binary without re-fetching over the network.
 */
export function getCachedOpenMlsWasmBytes(wasmPath = '/openmls_wasm_bg.wasm'): ArrayBuffer | null {
  const cached = wasmBytesCache.get(wasmPath);
  if (cached) return cached.slice(0);
  const first = wasmBytesCache.values().next().value as ArrayBuffer | undefined;
  return first ? first.slice(0) : null;
}

export async function loadOpenMlsWasm(wasmPath = '/openmls_wasm_bg.wasm'): Promise<OpenMlsWasmModule> {
  const cacheKey = wasmPath;
  let promise = wasmModuleCache.get(cacheKey);

  if (!promise) {
    promise = (async () => {
      const wasmModule = (await import('./wasm/openmls_wasm.js')) as unknown as OpenMlsWasmModule;
      let moduleOrPath: string | ArrayBuffer = wasmPath;
      let cachedBytes: ArrayBuffer | undefined;
      if (typeof window !== 'undefined' && typeof fetch === 'function') {
        const response = await fetch(wasmPath, { cache: 'no-store' });
        if (!response.ok) throw new Error('mls_artifact_unavailable');
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength < 1 || bytes.byteLength > 16_777_216) {
          throw new Error('mls_artifact_mismatch');
        }
        cachedBytes = bytes.slice(0);
        wasmBytesCache.set(cacheKey, cachedBytes);
        moduleOrPath = bytes;
      }
      await wasmModule.default({ module_or_path: moduleOrPath });
      wasmModule.init();
      return cachedBytes
        ? Object.assign({}, wasmModule, { __ermisWasmBytes: cachedBytes })
        : wasmModule;
    })().catch((error) => {
      wasmModuleCache.delete(cacheKey);
      throw error;
    });
    wasmModuleCache.set(cacheKey, promise);
  }

  return promise;
}
