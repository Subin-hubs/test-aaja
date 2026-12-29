// Sends notifications to phones and computers (the Web Push standard, RFC 8291 and RFC 8292).

const enc = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) { out.set(new Uint8Array(p), at); at += p.byteLength; }
  return out;
};

// This app's own identity for push services. Made once, then stored.
export async function makeKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    publicKey: b64(await crypto.subtle.exportKey('raw', pair.publicKey)),
    privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey),
  };
}

export function isSubscription(sub, env) {
  try {
    const url = new URL(sub.endpoint);
    if (url.protocol !== 'https:' && !env.ALLOW_HTTP_PUSH) return false;
    return unb64(sub.keys.p256dh).length === 65 && unb64(sub.keys.auth).length === 16;
  } catch { return false; }
}

async function encrypt(sub, text) {
  const theirKey = unb64(sub.keys.p256dh);
  const ours = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ourKey = new Uint8Array(await crypto.subtle.exportKey('raw', ours.publicKey));
  const theirs = await crypto.subtle.importKey('raw', theirKey, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, ours.privateKey, 256);
  const derive = async (secret, salt, info, size) => {
    const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
    return crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, size * 8);
  };
  const ikm = await derive(shared, unb64(sub.keys.auth), join(enc.encode('WebPush: info\0'), theirKey, ourKey), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await derive(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await derive(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, join(enc.encode(text), new Uint8Array([2])));
  return join(salt, new Uint8Array([0, 0, 16, 0, ourKey.length]), ourKey, body);
}

async function signature(endpoint, keys, contact) {
  const part = (o) => b64(enc.encode(JSON.stringify(o)));
  const head = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 43200, sub: contact })}`;
  const key = await crypto.subtle.importKey('jwk', keys.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head));
  return `vapid t=${head}.${b64(sig)}, k=${keys.publicKey}`;
}

// Returns 'sent', 'gone' (that device turned notifications off) or 'failed'.
export async function sendPush(sub, note, keys, contact) {
  try {
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        authorization: await signature(sub.endpoint, keys, contact),
        'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '3600', urgency: 'high',
      },
      body: await encrypt(sub, JSON.stringify(note)),
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) return 'sent';
    if (res.status === 404 || res.status === 410) return 'gone';
    console.error('Push was refused:', res.status, (await res.text()).slice(0, 200));
  } catch (err) { console.error('Push failed:', err.message); }
  return 'failed';
}
