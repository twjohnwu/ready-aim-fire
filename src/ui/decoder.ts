// The QR reader for browsers without their own (all on iPhones). Loaded only when somebody scans.
import { BarcodeDetector, prepareZXingModule, purgeZXingModule } from 'barcode-detector/ponyfill';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import type { Detector } from './scanner';

// By default the library fetches this file from a CDN; ours is part of the build and works offline.
// One object for all calls: the library loads the file anew whenever locateFile is another function.
const overrides = { locateFile: () => wasmUrl };

export async function createDecoder(): Promise<Detector> {
  try {
    await prepareZXingModule({ overrides, fireImmediately: true });
  } catch (error) {
    purgeZXingModule(); // so that the next try loads it anew
    throw error;
  }
  return new BarcodeDetector({ formats: ['qr_code'] });
}
