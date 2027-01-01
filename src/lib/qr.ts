// Local QR code generation. Keeps pairing URIs and payment addresses out of
// third-party QR image services.

import qrcode from 'qrcode-generator';

export interface QrOptions {
  /** Pixels per module. */
  cellSize?: number;
  /** Quiet zone in modules. */
  margin?: number;
  ecc?: 'L' | 'M' | 'Q' | 'H';
}

export function qrDataUrl(text: string, options: QrOptions = {}): string {
  const qr = qrcode(0, options.ecc ?? 'M');
  qr.addData(text);
  qr.make();
  return qr.createDataURL(options.cellSize ?? 4, options.margin ?? 4);
}
