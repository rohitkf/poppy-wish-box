/** Retail barcodes a pantry item can come from: EAN-8, UPC-A (12), EAN-13 and GTIN-14. */
const LENGTHS = [8, 12, 13, 14];

/**
 * True for a retail barcode whose last digit is the right GS1 check digit, so a misread
 * (a digit the camera got wrong) is rejected instead of looked up.
 */
export function isBarcode(code: string): boolean {
  if (!/^\d+$/.test(code) || !LENGTHS.includes(code.length)) return false;
  let sum = 0;
  // Weights 3, 1, 3, 1… from the digit just left of the check digit.
  for (let i = code.length - 2, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) sum += Number(code[i]) * w;
  return (10 - (sum % 10)) % 10 === Number(code[code.length - 1]);
}

/** Digits only, so "5 000157 024671" typed by hand still works. */
export const cleanBarcode = (s: string) => s.replace(/\D/g, "").slice(0, 14);
