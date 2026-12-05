// Zero-knowledge hybrid envelope encryption (RSA-OAEP + AES-256-GCM) using
// standard Web Crypto primitives. The browser generates a keypair locally,
// sends only `publicKey` to the server/Durable Object, and keeps `privateKey`
// strictly on the client so finished runs and cached output files stored at
// rest on Cloudflare cannot be read by the operator.

const RSA_PARAMS = {
  name: 'RSA-OAEP',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
};

const MAX_PUBLIC_KEY_B64 = 4096;

export const bytesToBase64 = (bytes) => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

export const base64ToBytes = (b64) => {
  const binary = atob(String(b64 || ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

export async function generateRunKeyPair() {
  const pair = await crypto.subtle.generateKey(RSA_PARAMS, true, ['encrypt', 'decrypt']);
  const [spki, pkcs8] = await Promise.all([
    crypto.subtle.exportKey('spki', pair.publicKey),
    crypto.subtle.exportKey('pkcs8', pair.privateKey),
  ]);
  return {
    publicKey: bytesToBase64(new Uint8Array(spki)),
    privateKey: bytesToBase64(new Uint8Array(pkcs8)),
  };
}

export async function importRunPublicKey(publicKeyB64) {
  if (typeof publicKeyB64 !== 'string' || !publicKeyB64 || publicKeyB64.length > MAX_PUBLIC_KEY_B64) {
    return null;
  }
  try {
    return await crypto.subtle.importKey(
      'spki',
      base64ToBytes(publicKeyB64),
      { name: 'RSA-OAEP', hash: 'SHA-256' },
      false,
      ['encrypt'],
    );
  } catch {
    return null;
  }
}

export async function sealJsonWithPublicKey(value, publicKeyOrB64) {
  const publicKey = typeof publicKeyOrB64 === 'string'
    ? await importRunPublicKey(publicKeyOrB64)
    : publicKeyOrB64;
  if (!publicKey) throw new Error('Invalid run public key.');

  const dek = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const [ciphertext, rawDek] = await Promise.all([
    crypto.subtle.encrypt({ name: 'AES-GCM', iv }, dek, plaintext),
    crypto.subtle.exportKey('raw', dek),
  ]);
  const wrappedKey = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, publicKey, rawDek);

  return {
    v: 1,
    alg: 'RSA-OAEP-AES-256-GCM',
    wrappedKey: bytesToBase64(new Uint8Array(wrappedKey)),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

export async function unsealJsonWithPrivateKey(envelope, privateKeyB64) {
  if (!envelope || envelope.v !== 1 || !privateKeyB64) {
    throw new Error('Missing encrypted payload or decryption key.');
  }
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    base64ToBytes(privateKeyB64),
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['decrypt'],
  );
  const rawDek = await crypto.subtle.decrypt(
    { name: 'RSA-OAEP' },
    privateKey,
    base64ToBytes(envelope.wrappedKey),
  );
  const dek = await crypto.subtle.importKey('raw', rawDek, { name: 'AES-GCM' }, false, ['decrypt']);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(envelope.iv) },
    dek,
    base64ToBytes(envelope.ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(new Uint8Array(plaintext)));
}
