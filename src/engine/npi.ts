/**
 * NPI checks and hashing for matching a user's own NPI list (SPEC 3.5). NPIs never enter SQL or the
 * query log: they are validated and hashed here with WebCrypto (browser and node 22), and only the
 * hashes are looked up in npi_hash.parquet.
 */

/**
 * True for a valid NPI: 10 digits whose last digit is the Luhn check digit of the first nine with the
 * card issuer prefix 80840 (CMS NPI standard), i.e. the Luhn sum of "80840" + all ten digits is 0 mod 10.
 */
export function isValidNpi(npi: string): boolean {
  if (!/^\d{10}$/.test(npi)) return false;
  const digits = `80840${npi}`;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    // double every second digit from the right, starting with the one left of the check digit
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** An NPI as typed or pasted: trimmed, surrounding quotes removed. */
export function cleanNpi(raw: string): string {
  return raw.trim().replace(/^["']+|["']+$/g, '').trim();
}

/** First 16 hex chars of sha256(`${salt}:${npi}`), the npi_hash column (SPEC 2). */
export async function npiHash(npi: string, salt: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${salt}:${npi}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let hex = '';
  for (const b of digest.subarray(0, 8)) hex += b.toString(16).padStart(2, '0');
  return hex;
}
