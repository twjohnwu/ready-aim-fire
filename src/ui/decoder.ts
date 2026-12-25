// The QR reader for browsers without their own (all on iPhones). Loaded only when somebody scans.
import { BarcodeDetector, prepareZXingModule, purgeZXingModule } from 'barcode-detector/ponyfill';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import type { Detector } from './scanner';

export async function createDecoder(): Promise<Detector> {
  try {
    // By default the library fetches this file from a CDN; ours is part of the build and works offline.
    await prepareZXingModule({ overrides: { locateFile: () => wasmUrl }, fireImmediately: true });
  } catch (error) {
    purgeZXingModule(); // so that the next try loads it anew
    throw error;
  }
  return new BarcodeDetector({ formats: ['qr_code'] });
}
