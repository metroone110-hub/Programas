import jsQR from 'jsqr';
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import zxingWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

interface DecodeRequest {
  type?: 'init' | 'decode';
  id?: number;
  wasmUrl?: string;
  buffer?: ArrayBuffer;
  width?: number;
  height?: number;
  attemptBoth?: boolean;
  tryDenoise?: boolean;
}

let wasmReady = false;
let wasmInitPromise: Promise<boolean> | null = null;

function resolveAssetUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl, self.location.origin).href;
  } catch {
    return rawUrl;
  }
}

function initWasm(customUrl?: string): Promise<boolean> {
  if (wasmReady) return Promise.resolve(true);
  if (wasmInitPromise) return wasmInitPromise;

  const targetWasmUrl = resolveAssetUrl(customUrl || zxingWasmUrl);
  wasmInitPromise = (async () => {
    try {
      await prepareZXingModule({
        overrides: {
          locateFile: (path: string, prefix: string) =>
            path.endsWith('.wasm') ? targetWasmUrl : `${prefix}${path}`,
        },
        fireImmediately: true,
      });
      wasmReady = true;
      return true;
    } catch {
      wasmReady = false;
      return false;
    }
  })();

  return wasmInitPromise;
}

// Warm up ZXing-C++ WASM immediately on worker boot
void initWasm();

function toImageData(clamped: Uint8ClampedArray, width: number, height: number): ImageData {
  if (typeof ImageData !== 'undefined') {
    const view = new Uint8ClampedArray(clamped.buffer as ArrayBuffer, clamped.byteOffset, clamped.byteLength);
    return new ImageData(view as Uint8ClampedArray<ArrayBuffer>, width, height);
  }
  return {
    data: clamped,
    width,
    height,
    colorSpace: 'srgb',
  } as ImageData;
}

self.onmessage = async (event: MessageEvent<DecodeRequest>) => {
  const payload = event.data || {};
  if (payload.type === 'init') {
    const ok = await initWasm(payload.wasmUrl);
    self.postMessage({ type: 'ready', wasmReady: ok });
    return;
  }

  const { id = 0, buffer, width = 0, height = 0, attemptBoth = true, tryDenoise = false } = payload;
  if (!buffer || width <= 0 || height <= 0) {
    self.postMessage({ id, data: null, engine: 'none', durationMs: 0 });
    return;
  }

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

  try {
    const clamped = new Uint8ClampedArray(buffer);

    if (!wasmReady) {
      await Promise.race([initWasm(payload.wasmUrl), new Promise<boolean>((r) => setTimeout(() => r(false), 60))]);
    }

    if (wasmReady) {
      const options: ReaderOptions = {
        formats: ['QRCode', 'MicroQRCode'],
        tryHarder: true,
        tryRotate: true,
        tryInvert: Boolean(attemptBoth),
        tryDownscale: true,
        tryDenoise: Boolean(tryDenoise),
        binarizer: 'LocalAverage',
        maxNumberOfSymbols: 1,
      };

      const imgData = toImageData(clamped, width, height);
      const results = await readBarcodes(imgData, options);
      const hit = results.find((r) => r.isValid && r.text && r.text.trim().length > 0) || results.find((r) => r.text && r.text.trim().length > 0);
      if (hit?.text) {
        const durationMs = Math.round(
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
        );
        self.postMessage({
          id,
          data: hit.text.trim(),
          engine: 'zxing-wasm',
          durationMs,
        });
        return;
      }
    }

    // Instant backup pass with jsQR while WASM warms up or for unusual contrast patterns
    const qr = jsQR(clamped, width, height, {
      inversionAttempts: attemptBoth ? 'attemptBoth' : 'dontInvert',
    });

    const durationMs = Math.round(
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
    );

    self.postMessage({
      id,
      data: qr && qr.data ? qr.data.trim() : null,
      engine: qr && qr.data ? 'jsqr' : 'none',
      durationMs,
    });
  } catch (err: any) {
    self.postMessage({
      id,
      data: null,
      error: err?.message || 'decode_error',
    });
  }
};
