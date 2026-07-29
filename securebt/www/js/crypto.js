'use strict';
const CryptoEngine = {
    keyPair: null,
    signKeyPair: null,
    sharedSecrets: {},
    publicKeys:   {},
    groupKeys:    {},
    sendCounters: {},
    sendSessions: {},
    recvCounters: {},
    ID_DB: 'SecureBT_identity',
    ID_DB_VERSION: 2,

    // ─── Генерация ключей ────────────────────────────────────────
    async generateKeys() {
        try {
            const saved = await this._loadIdentity();
            if (saved?.keyPair && saved?.signKeyPair) {
                this.keyPair = saved.keyPair;
                this.signKeyPair = saved.signKeyPair;
                await this._saveIdentity();
                return true;
            }

            [this.keyPair, this.signKeyPair] = await Promise.all([
                crypto.subtle.generateKey(
                    { name: 'ECDH', namedCurve: 'P-256' },
                    true,
                    ['deriveKey', 'deriveBits']
                ),
                crypto.subtle.generateKey(
                    { name: 'ECDSA', namedCurve: 'P-256' },
                    true,
                    ['sign', 'verify']
                )
            ]);
            await this._saveIdentity();
            return true;
        } catch (e) {
            console.error('generateKeys error:', e);
            return false;
        }
    },

    async exportPublicKey() {
        if (!this.keyPair || !this.signKeyPair) {
            throw new Error('Ключи не сгенерированы');
        }
        const [ecdh, ecdsa] = await Promise.all([
            crypto.subtle.exportKey('raw', this.keyPair.publicKey),
            crypto.subtle.exportKey('raw', this.signKeyPair.publicKey)
        ]);
        return { ecdh: this.b64(ecdh), ecdsa: this.b64(ecdsa) };
    },

    async importPeerKey(peerId, keyData) {
        if (!peerId || !keyData?.ecdh || !keyData?.ecdsa) {
            throw new Error('Неверные данные ключа');
        }
        const [ecdh, ecdsa] = await Promise.all([
            crypto.subtle.importKey(
                'raw', this.unb64(keyData.ecdh),
                { name: 'ECDH', namedCurve: 'P-256' },
                true, []
            ),
            crypto.subtle.importKey(
                'raw', this.unb64(keyData.ecdsa),
                { name: 'ECDSA', namedCurve: 'P-256' },
                true, ['verify']
            )
        ]);
        this.publicKeys[peerId] = {
            ecdh,
            ecdsa,
            ecdhRaw: keyData.ecdh,
            ecdsaRaw: keyData.ecdsa
        };
    },

    async deriveSecret(peerId) {
        if (!this.publicKeys[peerId]) {
            throw new Error('Нет публичного ключа для ' + peerId);
        }
        if (!this.keyPair) {
            throw new Error('Свои ключи не сгенерированы');
        }
        const secret = await crypto.subtle.deriveKey(
            { name: 'ECDH', public: this.publicKeys[peerId].ecdh },
            this.keyPair.privateKey,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
        this.sharedSecrets[peerId] = secret;
        this.sendCounters[peerId] = 0;
        this.sendSessions[peerId] = this.safeUUID().slice(0, 16);
    },

    // ─── Групповые ключи ─────────────────────────────────────────
    async generateGroupKey(groupId) {
        const key = await crypto.subtle.generateKey(
            { name: 'AES-GCM', length: 256 },
            true,
            ['encrypt', 'decrypt']
        );
        this.groupKeys[groupId] = key;
        this.sendCounters[groupId] = 0;
        this.sendSessions[groupId] = this.safeUUID().slice(0, 16);
        return key;
    },

    async exportGroupKey(groupId) {
        if (!this.groupKeys[groupId]) {
            throw new Error('Нет группового ключа ' + groupId);
        }
        const raw = await crypto.subtle.exportKey('raw', this.groupKeys[groupId]);
        return this.b64(raw);
    },

    async importGroupKey(groupId, keyB64) {
        if (!groupId || !keyB64) throw new Error('Неверные параметры');
        const key = await crypto.subtle.importKey(
            'raw', this.unb64(keyB64),
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
        this.groupKeys[groupId] = key;
        this.sendCounters[groupId] = 0;
        this.sendSessions[groupId] = this.safeUUID().slice(0, 16);
    },

    // Зашифровать групповой ключ для пира через личный канал
    async encryptGroupKeyForPeer(peerId, groupId) {
        const keyB64 = await this.exportGroupKey(groupId);
        return await this.encrypt(peerId, keyB64, false);
    },

    async decryptGroupKeyFromPeer(peerId, encryptedPayload) {
        return await this.decryptText(peerId, encryptedPayload, false);
    },

    // ─── Шифрование ──────────────────────────────────────────────
    async encrypt(keyId, plaintext, isGroup = false) {
        const key = isGroup
            ? this.groupKeys[keyId]
            : this.sharedSecrets[keyId];

        if (!key) throw new Error('Нет ключа для ' + keyId);

        const iv = crypto.getRandomValues(new Uint8Array(12));

        if (!this.sendCounters[keyId]) this.sendCounters[keyId] = 0;
        if (!this.sendSessions[keyId]) {
            this.sendSessions[keyId] = this.safeUUID().slice(0, 16);
        }
        const counter = ++this.sendCounters[keyId];

        // Оборачиваем с метаданными для защиты от replay
        const isBinary = !(typeof plaintext === 'string');
        const dataStr = isBinary
            ? this.b64(plaintext instanceof Uint8Array
                ? plaintext
                : new Uint8Array(plaintext))
            : plaintext;

        const wrapper = JSON.stringify({
            d: dataStr,
            c: counter,
            s: this.sendSessions[keyId],
            t: Date.now(),
            b: isBinary
        });
        const encoded = new TextEncoder().encode(wrapper);

        const ct = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv },
            key,
            encoded
        );

        // Подпись своим ECDSA ключом
        const toSign = new Uint8Array(iv.length + ct.byteLength);
        toSign.set(iv, 0);
        toSign.set(new Uint8Array(ct), iv.length);

        const sig = await crypto.subtle.sign(
            { name: 'ECDSA', hash: { name: 'SHA-256' } },
            this.signKeyPair.privateKey,
            toSign
        );

        return {
            iv:  this.b64(iv),
            ct:  this.b64(ct),
            sig: this.b64(sig),
            c:   counter
        };
    },

    async decrypt(keyId, payload, isGroup = false, signerId = null) {
        const key = isGroup
            ? this.groupKeys[keyId]
            : this.sharedSecrets[keyId];

        if (!key) throw new Error('Нет ключа для ' + keyId);

        if (typeof payload === 'string') {
            throw new Error('Старый неподписанный формат payload отклонён');
        }

        const { iv: ivB64, ct: ctB64, sig: sigB64 } = payload;
        if (!ivB64 || !ctB64) throw new Error('Неверный формат payload');

        const iv = this.unb64(ivB64);
        const ct = this.unb64(ctB64);

        const verifierId = isGroup ? signerId : keyId;
        if (!sigB64) {
            throw new Error('Нет подписи payload');
        }
        if (verifierId && this.publicKeys[verifierId]?.ecdsa) {
            const toVerify = new Uint8Array(iv.length + ct.length);
            toVerify.set(iv, 0);
            toVerify.set(ct, iv.length);

            const valid = await crypto.subtle.verify(
                { name: 'ECDSA', hash: { name: 'SHA-256' } },
                this.publicKeys[verifierId].ecdsa,
                this.unb64(sigB64),
                toVerify
            );
            if (!valid) {
                throw new Error('Проверка подлинности не пройдена. Переподключитесь к контакту.');
            }
        } else {
            throw new Error('Нет ключа подписи для проверки payload');
        }

        return await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv }, key, ct
        );
    },

    async decryptText(keyId, payload, isGroup = false, signerId = null) {
        const buf  = await this.decrypt(keyId, payload, isGroup, signerId);
        const text = new TextDecoder().decode(buf);

        try {
            const { d, c, s, t, b } = JSON.parse(text);

            if (!isGroup && typeof c === 'number') {
                const storeKey = 'p:' + keyId + (s ? ':' + s : '');
                const stored = await this._loadRecvCounter(storeKey);
                const last = Math.max(this.recvCounters[storeKey] ?? -1, stored);
                if (c <= last) {
                    throw new Error('Replay packet rejected');
                }
                this.recvCounters[storeKey] = c;
                await this._saveRecvCounter(storeKey, c);
            } else if (isGroup && signerId && typeof c === 'number') {
                const storeKey = 'g:' + keyId + ':' + signerId + (s ? ':' + s : '');
                const stored = await this._loadRecvCounter(storeKey);
                const last = Math.max(this.recvCounters[storeKey] ?? -1, stored);
                if (c <= last) {
                    throw new Error('Replay packet rejected');
                }
                this.recvCounters[storeKey] = c;
                await this._saveRecvCounter(storeKey, c);
            }

            // Предупреждение о старых сообщениях
            if (t && Date.now() - t > 600000) {
                console.warn('⚠️ Сообщение старше 10 минут');
            }

            return d; // строка или base64 бинарного
        } catch (e) {
            if (e.message.includes('Replay')) throw e;
            return text; // старый формат
        }
    },

    // ─── Fingerprint и верификация ───────────────────────────────
    async getFingerprint() {
        if (!this.keyPair) return '??????';
        const raw  = await crypto.subtle.exportKey('raw', this.keyPair.publicKey);
        const hash = await crypto.subtle.digest('SHA-256', raw);
        return Array.from(new Uint8Array(hash))
            .slice(0, 6)
            .map(b => b.toString(16).padStart(2, '0'))
            .join('')
            .toUpperCase();
    },

    // 8-символьный hex код (намного безопаснее 4-значного числа)
    async getVerifyCode(peerId) {
        if (!this.publicKeys[peerId] || !this.keyPair) return '????????';
        const myRaw = await crypto.subtle.exportKey(
            'raw',
            this.keyPair.publicKey
        );
        const peerRaw = this.publicKeys[peerId].ecdhRaw
            ? this.unb64(this.publicKeys[peerId].ecdhRaw)
            : await crypto.subtle.exportKey(
                'raw',
                this.publicKeys[peerId].ecdh
            );
        const a = new Uint8Array(myRaw);
        const b = new Uint8Array(peerRaw);
        const combined = new Uint8Array(a.length);
        for (let i = 0; i < a.length; i++) {
            combined[i] = a[i] ^ b[i % b.length];
        }
        const hash = await crypto.subtle.digest('SHA-256', combined);
        return Array.from(new Uint8Array(hash))
            .slice(0, 4)
            .map(b => b.toString(16).padStart(2, '0'))
            .join('')
            .toUpperCase();
    },

    // peerId из хэша публичного ключа — нельзя подделать
    async peerIdFromKey(ecdhKeyB64) {
        const raw  = this.unb64(ecdhKeyB64);
        const hash = await crypto.subtle.digest('SHA-256', raw);
        return 'p_' + Array.from(new Uint8Array(hash))
            .slice(0, 8)
            .map(b => b.toString(16).padStart(2, '0'))
            .join('');
    },

    // Криптографически безопасный UUID
    safeUUID() {
        const b = crypto.getRandomValues(new Uint8Array(16));
        return Array.from(b).map(x => x.toString(16).padStart(2,'0')).join('');
    },

    async signObject(value) {
        if (!this.signKeyPair?.privateKey) {
            throw new Error('Ключ подписи не готов');
        }
        const data = new TextEncoder().encode(JSON.stringify(value));
        const signature = await crypto.subtle.sign(
            { name: 'ECDSA', hash: { name: 'SHA-256' } },
            this.signKeyPair.privateKey,
            data
        );
        return this.b64(signature);
    },

    async verifyObject(value, signatureB64, publicKeyB64) {
        if (!signatureB64 || !publicKeyB64) return false;
        const key = await crypto.subtle.importKey(
            'raw',
            this.unb64(publicKeyB64),
            { name: 'ECDSA', namedCurve: 'P-256' },
            false,
            ['verify']
        );
        return crypto.subtle.verify(
            { name: 'ECDSA', hash: { name: 'SHA-256' } },
            key,
            this.unb64(signatureB64),
            new TextEncoder().encode(JSON.stringify(value))
        );
    },

    // ─── Утилиты ─────────────────────────────────────────────────
    b64(buf) {
        const bytes = buf instanceof Uint8Array
            ? buf
            : new Uint8Array(buf instanceof ArrayBuffer ? buf : buf.buffer);
        let s = '';
        for (let i = 0; i < bytes.length; i++) {
            s += String.fromCharCode(bytes[i]);
        }
        return btoa(s);
    },

    unb64(str) {
        const s = atob(str);
        const b = new Uint8Array(s.length);
        for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
        return b;
    },

    async _openIdentityDb() {
        if (!window.indexedDB) return null;
        return new Promise((resolve) => {
            let done = false;
            const finish = value => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve(value || null);
            };
            const timer = setTimeout(() => {
                console.warn('Identity DB open timeout');
                finish(null);
            }, 5000);
            try {
                const req = indexedDB.open(this.ID_DB, this.ID_DB_VERSION);
                req.onupgradeneeded = e => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains('keys')) {
                        db.createObjectStore('keys', { keyPath: 'id' });
                    }
                    if (!db.objectStoreNames.contains('counters')) {
                        db.createObjectStore('counters', { keyPath: 'id' });
                    }
                };
                req.onsuccess = () => finish(req.result);
                req.onerror = () => finish(null);
                req.onblocked = () => finish(null);
            } catch (e) {
                console.warn('Identity DB open exception:', e);
                finish(null);
            }
        });
    },

    async _loadIdentity() {
        const record = await this._readIdentityRecord();
        if (!record) return null;

        try {
            if (record.v === 3 && record.nativeEncrypted && record.blob) {
                const plain = await this._nativeDecryptJson(record.blob);
                if (!plain) return null;
                return await this._importIdentityRecord(plain);
            }

            if (record.v === 2 && record.ecdh?.private && record.ecdh?.public &&
                record.ecdsa?.private && record.ecdsa?.public) {
                return await this._importIdentityRecord(record);
            }

            if (record.keyPair && record.signKeyPair) {
                const identity = {
                    keyPair: record.keyPair,
                    signKeyPair: record.signKeyPair
                };
                return await this._validateIdentity(identity) ? identity : null;
            }
        } catch (e) {
            console.warn('Stored identity is invalid, creating a new one:', e);
        }

        return null;
    },

    async _importIdentityRecord(record) {
        const [ecdhPrivate, ecdhPublic, ecdsaPrivate, ecdsaPublic] =
            await Promise.all([
                crypto.subtle.importKey(
                    'jwk', record.ecdh.private,
                    { name: 'ECDH', namedCurve: 'P-256' },
                    true, ['deriveKey', 'deriveBits']
                ),
                crypto.subtle.importKey(
                    'jwk', record.ecdh.public,
                    { name: 'ECDH', namedCurve: 'P-256' },
                    true, []
                ),
                crypto.subtle.importKey(
                    'jwk', record.ecdsa.private,
                    { name: 'ECDSA', namedCurve: 'P-256' },
                    true, ['sign']
                ),
                crypto.subtle.importKey(
                    'jwk', record.ecdsa.public,
                    { name: 'ECDSA', namedCurve: 'P-256' },
                    true, ['verify']
                )
            ]);

        const identity = {
            keyPair: { privateKey: ecdhPrivate, publicKey: ecdhPublic },
            signKeyPair: { privateKey: ecdsaPrivate, publicKey: ecdsaPublic }
        };
        return await this._validateIdentity(identity) ? identity : null;
    },

    async _readIdentityRecord() {
        const db = await this._openIdentityDb();
        if (!db) return null;
        return new Promise((resolve) => {
            const tx = db.transaction('keys', 'readonly');
            const req = tx.objectStore('keys').get('identity');
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => resolve(null);
            tx.oncomplete = () => db.close();
        });
    },

    async _saveIdentity() {
        const db = await this._openIdentityDb();
        if (!db) return;
        if (!this.keyPair || !this.signKeyPair) return;

        let record;
        try {
            const [ecdhPrivate, ecdhPublic, ecdsaPrivate, ecdsaPublic] =
                await Promise.all([
                    crypto.subtle.exportKey('jwk', this.keyPair.privateKey),
                    crypto.subtle.exportKey('jwk', this.keyPair.publicKey),
                    crypto.subtle.exportKey('jwk', this.signKeyPair.privateKey),
                    crypto.subtle.exportKey('jwk', this.signKeyPair.publicKey)
                ]);
            const plainRecord = {
                id: 'identity',
                v: 2,
                ecdh: { private: ecdhPrivate, public: ecdhPublic },
                ecdsa: { private: ecdsaPrivate, public: ecdsaPublic },
                ts: Date.now()
            };
            const encrypted = await this._nativeEncryptJson(plainRecord);
            record = encrypted
                ? { id: 'identity', v: 3, nativeEncrypted: true, blob: encrypted, ts: Date.now() }
                : plainRecord;
        } catch (e) {
            console.error('Identity export error:', e);
            db.close();
            return;
        }

        return new Promise((resolve) => {
            const tx = db.transaction('keys', 'readwrite');
            tx.objectStore('keys').put(record);
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => { db.close(); resolve(); };
        });
    },

    async _validateIdentity(identity) {
        try {
            const keyPair = identity?.keyPair;
            const signKeyPair = identity?.signKeyPair;
            if (!keyPair?.privateKey || !keyPair?.publicKey ||
                !signKeyPair?.privateKey || !signKeyPair?.publicKey) {
                return false;
            }

            await crypto.subtle.exportKey('raw', keyPair.publicKey);
            await Promise.all([
                crypto.subtle.exportKey('jwk', keyPair.privateKey),
                crypto.subtle.exportKey('jwk', keyPair.publicKey),
                crypto.subtle.exportKey('jwk', signKeyPair.privateKey),
                crypto.subtle.exportKey('jwk', signKeyPair.publicKey)
            ]);

            await crypto.subtle.deriveBits(
                { name: 'ECDH', public: keyPair.publicKey },
                keyPair.privateKey,
                256
            );

            const test = new Uint8Array([1, 2, 3, 4]);
            const sig = await crypto.subtle.sign(
                { name: 'ECDSA', hash: { name: 'SHA-256' } },
                signKeyPair.privateKey,
                test
            );
            return await crypto.subtle.verify(
                { name: 'ECDSA', hash: { name: 'SHA-256' } },
                signKeyPair.publicKey,
                sig,
                test
            );
        } catch (_) {
            return false;
        }
    },

    async _nativeEncryptJson(data) {
        try {
            if (!window.SecureBTNative?.encryptLocal) return null;
            return window.SecureBTNative.encryptLocal(JSON.stringify(data));
        } catch (e) {
            console.warn('Native identity encrypt failed:', e);
            return null;
        }
    },

    async _nativeDecryptJson(blob) {
        try {
            if (!window.SecureBTNative?.decryptLocal) return null;
            const text = window.SecureBTNative.decryptLocal(blob);
            return text ? JSON.parse(text) : null;
        } catch (e) {
            console.warn('Native identity decrypt failed:', e);
            return null;
        }
    },

    async _loadRecvCounter(id) {
        const db = await this._openIdentityDb();
        if (!db || !id) return -1;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction('counters', 'readonly');
                const req = tx.objectStore('counters').get(id);
                req.onsuccess = () => resolve(
                    typeof req.result?.value === 'number' ? req.result.value : -1
                );
                req.onerror = () => resolve(-1);
                tx.oncomplete = () => db.close();
                tx.onerror = () => { db.close(); resolve(-1); };
            } catch (_) {
                try { db.close(); } catch (e) {}
                resolve(-1);
            }
        });
    },

    async _saveRecvCounter(id, value) {
        const db = await this._openIdentityDb();
        if (!db || !id || typeof value !== 'number') return;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction('counters', 'readwrite');
                tx.objectStore('counters').put({ id, value, ts: Date.now() });
                tx.oncomplete = () => { db.close(); resolve(); };
                tx.onerror = () => { db.close(); resolve(); };
            } catch (_) {
                try { db.close(); } catch (e) {}
                resolve();
            }
        });
    },

    async destroyIdentity() {
        const db = await this._openIdentityDb();
        if (!db) return;
        return new Promise((resolve) => {
            const stores = db.objectStoreNames.contains('counters')
                ? ['keys', 'counters']
                : ['keys'];
            const tx = db.transaction(stores, 'readwrite');
            tx.objectStore('keys').clear();
            if (db.objectStoreNames.contains('counters')) {
                tx.objectStore('counters').clear();
            }
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => { db.close(); resolve(); };
        });
    },

    // ─── Очистка ─────────────────────────────────────────────────
    clearPeer(peerId) {
        delete this.sharedSecrets[peerId];
        delete this.publicKeys[peerId];
        delete this.sendCounters[peerId];
        delete this.sendSessions[peerId];
        Object.keys(this.recvCounters)
            .filter(k => k.startsWith('p:' + peerId + ':') || k === 'p:' + peerId)
            .forEach(k => delete this.recvCounters[k]);
    },

    clearAll() {
        this.keyPair      = null;
        this.signKeyPair  = null;
        this.sharedSecrets = {};
        this.publicKeys   = {};
        this.groupKeys    = {};
        this.sendCounters = {};
        this.sendSessions = {};
        this.recvCounters = {};
    }
};
