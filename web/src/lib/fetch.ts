/** Streaming downloads with byte progress, and content checks against meta.json. */

/** Stream a file into one buffer, reporting bytes as they arrive. `expected` preallocates when known. */
export async function fetchBytes(url: string, expected: number, onBytes?: (loaded: number) => void): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url.split('?')[0]} answered HTTP ${res.status}`);
  if (!res.body) {
    const whole = new Uint8Array(await res.arrayBuffer());
    onBytes?.(whole.byteLength);
    return whole;
  }
  const reader = res.body.getReader();
  let buf = new Uint8Array(expected > 0 ? expected : 1 << 20);
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.byteLength > buf.byteLength) {
      const grown = new Uint8Array(Math.max(buf.byteLength * 2, n + value.byteLength));
      grown.set(buf.subarray(0, n));
      buf = grown;
    }
    buf.set(value, n);
    n += value.byteLength;
    onBytes?.(n);
  }
  return n === buf.byteLength ? buf : buf.slice(0, n);
}

/** Hex SHA-256, or null where the browser cannot hash (non-secure contexts). */
export async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Throw when a downloaded file does not match its size or checksum in meta.json. */
export async function checkFile(
  name: string,
  bytes: Uint8Array,
  want: { bytes: number; sha256: string } | undefined,
): Promise<boolean> {
  if (!want) return false;
  if (want.bytes > 0 && bytes.byteLength !== want.bytes) {
    throw new Error(
      `${name} has ${bytes.byteLength.toLocaleString('en-US')} bytes, expected ${want.bytes.toLocaleString('en-US')}. A cached copy may be stale.`,
    );
  }
  const hash = await sha256Hex(bytes);
  if (hash === null || !want.sha256) return false;
  if (hash !== want.sha256) throw new Error(`${name} does not match its checksum in meta.json. A cached copy may be stale.`);
  return true;
}
