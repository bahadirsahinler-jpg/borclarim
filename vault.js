const vault = (() => {
  const legacyKey = 'borclarim-v1';
  const vaultKey = 'borclarim-vault';
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const random = size => crypto.getRandomValues(new Uint8Array(size));

  async function derive(password, salt, version) {
    const material = await crypto.subtle.importKey(
      'raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']
    );
    return crypto.subtle.deriveKey({
      name: 'PBKDF2', salt, iterations: version === 1 ? 250000 : 600000, hash: 'SHA-256'
    }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function encrypt(data, key, salt) {
    const iv = random(12);
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(data))
    );
    return { version: 2, salt: [...salt], iv: [...iv], cipher: [...new Uint8Array(cipher)] };
  }

  async function decrypt(envelope, password) {
    const bytes = (value, length) => Array.isArray(value) &&
      (length === undefined || value.length === length) &&
      value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255);
    if (![1, 2].includes(envelope?.version) || !bytes(envelope.salt, 16) ||
        !bytes(envelope.iv, 12) || !bytes(envelope.cipher) || envelope.cipher.length < 16) {
      throw new Error('Şifreli dosya biçimi geçersiz.');
    }
    const salt = new Uint8Array(envelope.salt);
    const key = await derive(password, salt, envelope.version);
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(envelope.iv) }, key, new Uint8Array(envelope.cipher)
    );
    return { data: JSON.parse(decoder.decode(plaintext)), key, salt };
  }

  function write(previous, encrypted, legacy) {
    const store = () => {
      if (localStorage.getItem(vaultKey) !== previous ||
          (legacy !== undefined && localStorage.getItem(legacyKey) !== legacy)) {
        throw new Error('Kayıt başka bir sekmede değişti. Kasayı yeniden açın.');
      }
      const saved = JSON.stringify(encrypted);
      localStorage.setItem(vaultKey, saved);
      if (legacy !== undefined) localStorage.removeItem(legacyKey);
      return saved;
    };
    return navigator.locks ? navigator.locks.request(vaultKey, store) : store();
  }

  return { legacyKey, vaultKey, random, derive, encrypt, decrypt, write };
})();
