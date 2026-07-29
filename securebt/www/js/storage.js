'use strict';
const Storage = {
    db:      null,
    enabled: true,
    storageKey: null,
    DB_NAME: 'SecureBT_v2',
    DB_VERSION: 4,
    MAX_MESSAGES_PER_CHAT: 500,

    async init() {
        if (!window.indexedDB) {
            console.warn('IndexedDB is not supported');
            this.enabled = false;
            return;
        }
        return new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve();
            };
            const timer = setTimeout(() => {
                console.warn('IndexedDB open timeout');
                this.db = null;
                this.enabled = false;
                finish();
            }, 6000);

            try {
                const req = indexedDB.open(this.DB_NAME, this.DB_VERSION);

                req.onupgradeneeded = e => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains('messages')) {
                        const ms = db.createObjectStore('messages',
                            { keyPath: 'id', autoIncrement: true });
                        ms.createIndex('chatId', 'chatId', { unique: false });
                        ms.createIndex('ts',     'ts',     { unique: false });
                    }
                    if (!db.objectStoreNames.contains('contacts')) {
                        db.createObjectStore('contacts', { keyPath: 'peerId' });
                    }
                    if (!db.objectStoreNames.contains('groups')) {
                        db.createObjectStore('groups', { keyPath: 'groupId' });
                    }
                    if (!db.objectStoreNames.contains('media')) {
                        db.createObjectStore('media',
                            { keyPath: 'id', autoIncrement: true });
                    }
                    if (!db.objectStoreNames.contains('settings')) {
                        db.createObjectStore('settings', { keyPath: 'id' });
                    }
                };

                req.onsuccess = async e => {
                    this.db = e.target.result;
                    this.db.onerror = ev => {
                        console.error('IndexedDB error:', ev.target.error);
                    };
                    try {
                        await Promise.race([
                            this._initStorageKey(),
                            new Promise(r => setTimeout(r, 4000))
                        ]);
                    } catch (e) {
                        console.warn('Storage key init failed:', e);
                        this.storageKey = null;
                    }
                    console.log('Storage ready');
                    finish();
                };

                req.onerror = () => {
                    console.warn('IndexedDB open error:', req.error);
                    this.db = null;
                    this.enabled = false;
                    finish();
                };

                req.onblocked = () => {
                    console.warn('IndexedDB blocked');
                    this.db = null;
                    this.enabled = false;
                    finish();
                };
            } catch (e) {
                console.warn('IndexedDB exception:', e);
                this.db = null;
                this.enabled = false;
                finish();
            }
        });
    },

    setEnabled(val) { this.enabled = !!val; },

    // ─── Сообщения ───────────────────────────────────────────────
    async saveMessage(chatId, msg) {
        if (!this.enabled || !this.db || !chatId) return null;

        // Не сохраняем временные blob URL и id
        const sensitive = {
            text:     msg.text     || '',
            fileName: msg.fileName || null
        };
        const enc = this.storageKey
            ? await this._encryptJson(sensitive)
            : null;

        const toSave = {
            chatId,
            messageId: msg.messageId || null,
            text:      enc ? '' : sensitive.text,
            type:      msg.type      || 'text',
            out:       !!msg.out,
            ts:        msg.ts        || Date.now(),
            status:    msg.status    || 'sent',
            sender:    msg.sender    || null,
            duration:  msg.duration  || null,
            fileName:  enc ? null : sensitive.fileName,
            fileSize:  msg.fileSize  || null,
            mime:      msg.mime      || null,
            mediaId:   msg.mediaId   || null,
            enc
            // blobUrl НЕ сохраняем — временный URL
        };

        const id = await this._add('messages', toSave);
        if (id !== null && id !== undefined) msg.id = id;
        // Применяем лимит асинхронно
        this._enforceLimit(chatId).catch(() => {});
        return id;
    },

    async deleteMessage(chatId, msg) {
        if (!this.db || !chatId || !msg) return false;
        const mediaId = msg.mediaId || null;
        const deleted = await new Promise((resolve) => {
            try {
                const tx = this.db.transaction('messages', 'readwrite');
                const store = tx.objectStore('messages');
                if (msg.id !== null && msg.id !== undefined) {
                    store.delete(msg.id);
                } else {
                    const req = store.index('chatId').openCursor(IDBKeyRange.only(chatId));
                    req.onsuccess = e => {
                        const cursor = e.target.result;
                        if (!cursor) return;
                        const value = cursor.value || {};
                        const sameMessage = msg.messageId
                            ? value.messageId === msg.messageId
                            : value.ts === msg.ts && value.out === !!msg.out;
                        if (sameMessage) cursor.delete();
                        else cursor.continue();
                    };
                }
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
            } catch (_) { resolve(false); }
        });
        if (deleted && mediaId) {
            try {
                const tx = this.db.transaction('media', 'readwrite');
                tx.objectStore('media').delete(mediaId);
            } catch (_) {}
        }
        return deleted;
    },

    async _enforceLimit(chatId) {
        if (!this.db) return;
        const count = await this._countByChatId(chatId);
        if (count <= this.MAX_MESSAGES_PER_CHAT) return;

        const toDelete = count - this.MAX_MESSAGES_PER_CHAT;
        return new Promise((resolve) => {
            const tx    = this.db.transaction('messages', 'readwrite');
            const store = tx.objectStore('messages');
            const idx   = store.index('chatId');
            // Курсор по chatId, сортировка по id (автоинкремент = хронология)
            const req = idx.openCursor(IDBKeyRange.only(chatId));
            let deleted = 0;
            req.onsuccess = e => {
                const cursor = e.target.result;
                if (cursor && deleted < toDelete) {
                    cursor.delete();
                    deleted++;
                    cursor.continue();
                } else {
                    resolve();
                }
            };
            req.onerror = () => resolve();
        });
    },

    async _countByChatId(chatId) {
        if (!this.db) return 0;
        return new Promise((resolve) => {
            const tx  = this.db.transaction('messages', 'readonly');
            const idx = tx.objectStore('messages').index('chatId');
            const req = idx.count(IDBKeyRange.only(chatId));
            req.onsuccess = () => resolve(req.result || 0);
            req.onerror   = () => resolve(0);
        });
    },

    async getMessages(chatId, limit = 100) {
        if (!this.db || !chatId) return [];
        return new Promise((resolve) => {
            const tx  = this.db.transaction('messages', 'readonly');
            const idx = tx.objectStore('messages').index('chatId');
            const req = idx.getAll(IDBKeyRange.only(chatId));
            req.onsuccess = async () => {
                const all = (req.result || []);
                for (const msg of all) {
                    if (msg.enc && this.storageKey) {
                        try {
                            const dec = await this._decryptJson(msg.enc);
                            msg.text = dec.text || '';
                            msg.fileName = dec.fileName || null;
                        } catch (_) {
                            msg.text = '[не удалось расшифровать]';
                        }
                    }
                }
                // Сортируем по ts (время создания)
                all.sort((a, b) => (a.ts || 0) - (b.ts || 0));
                resolve(all.slice(-limit));
            };
            req.onerror = () => resolve([]);
        });
    },

    // ─── Контакты ────────────────────────────────────────────────
    async saveContact(contact) {
        if (!this.db || !contact?.peerId) return null;
        const toSave = {
            peerId:   contact.peerId,
            deviceId: contact.deviceId || null,
            name:     contact.name     || 'Контакт',
            verified: !!contact.verified,
            avatar:   contact.avatar   || null,
            keys:     contact.keys     || null,
            ts:       Date.now()
        };
        return this._put('contacts', toSave);
    },

    async getContacts() {
        if (!this.db) return [];
        return this._getAll('contacts');
    },

    // ─── Группы ──────────────────────────────────────────────────
    async saveGroup(group) {
        if (!this.db || !group?.groupId) return null;
        let keyB64 = group.keyB64 || group.groupKey || null;
        if (!keyB64 && typeof CryptoEngine !== 'undefined' &&
            CryptoEngine.groupKeys?.[group.groupId]) {
            try { keyB64 = await CryptoEngine.exportGroupKey(group.groupId); }
            catch (_) {}
        }
        const keyEnc = keyB64 && this.storageKey
            ? await this._encryptJson({ keyB64 })
            : null;
        const toSave = {
            groupId: group.groupId,
            name:    group.name    || 'Группа',
            members: group.members || [],
            myRole:  group.myRole  || 'member',
            adminId: group.adminId || null,
            keyEnc,
            ts:      Date.now()
        };
        return this._put('groups', toSave);
    },

    async getGroups() {
        if (!this.db) return [];
        const groups = await this._getAll('groups');
        for (const group of groups) {
            if (!group?.keyEnc || !this.storageKey) continue;
            try {
                const secret = await this._decryptJson(group.keyEnc);
                group.keyB64 = secret?.keyB64 || null;
            } catch (_) {
                group.keyB64 = null;
            }
        }
        return groups;
    },

    // ─── Настройки ───────────────────────────────────────────────
    async saveSetting(id, value) {
        if (!this.db || !id) return null;
        return this._put('settings', { id, value, ts: Date.now() });
    },

    async getSetting(id, fallback = null) {
        if (!this.db || !id) return fallback;
        const item = await this._get('settings', id);
        return item && Object.prototype.hasOwnProperty.call(item, 'value')
            ? item.value
            : fallback;
    },

    async deleteSetting(id) {
        if (!this.db || !id) return;
        return new Promise((resolve) => {
            try {
                const tx = this.db.transaction('settings', 'readwrite');
                tx.objectStore('settings').delete(id);
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            } catch (_) { resolve(); }
        });
    },

    // ─── Медиа ───────────────────────────────────────────────────
    async saveMedia(blob, type) {
        if (!this.db || !blob) return null;
        if (blob.size > 10 * 1024 * 1024) {
            console.warn('Медиа > 10MB, не сохраняем');
            return null;
        }
        const payload = this.storageKey
            ? await this._encryptBytes(await this._blobToBytes(blob))
            : null;
        return new Promise((resolve) => {
            const tx  = this.db.transaction('media', 'readwrite');
            const req = tx.objectStore('media').add({
                blob: payload ? null : blob,
                enc: payload,
                type, mime: blob.type || '', ts: Date.now(), size: blob.size
            });
            req.onsuccess = () => resolve(req.result);
            req.onerror   = () => resolve(null);
        });
    },

    _blobToBytes(blob) {
        if (blob && typeof blob.arrayBuffer === 'function') {
            return blob.arrayBuffer().then(buf => new Uint8Array(buf));
        }
        return new Promise((resolve, reject) => {
            try {
                const reader = new FileReader();
                reader.onload = () => resolve(new Uint8Array(reader.result));
                reader.onerror = () => reject(reader.error || new Error('Blob read failed'));
                reader.readAsArrayBuffer(blob);
            } catch (e) {
                reject(e);
            }
        });
    },

    async getMedia(id) {
        if (!this.db || !id) return null;
        const item = await this._get('media', id);
        if (!item?.enc || !this.storageKey) return item;
        try {
            const bytes = await this._decryptBytes(item.enc);
            return {
                ...item,
                blob: new Blob([bytes], { type: item.mime || item.type || 'application/octet-stream' })
            };
        } catch (_) {
            return null;
        }
    },

    // ─── Размер хранилища ────────────────────────────────────────
    async getSize() {
        try {
            if (navigator.storage?.estimate) {
                const { usage } = await navigator.storage.estimate();
                if (usage) return (usage / 1024 / 1024).toFixed(1) + ' MB';
            }
        } catch (_) {}
        return '? MB';
    },

    // ─── Очистка ─────────────────────────────────────────────────
    async clearAll() {
        if (!this.db) return;
        return new Promise((resolve) => {
            const stores = ['messages', 'media'];
            const tx = this.db.transaction(stores, 'readwrite');
            stores.forEach(s => tx.objectStore(s).clear());
            tx.oncomplete = () => {
                if (typeof UI !== 'undefined') {
                    UI.showToast('🗑️ История очищена');
                }
                resolve();
            };
            tx.onerror = () => resolve();
        });
    },

    async destroyAll() {
        if (!this.db) return;
        return new Promise((resolve) => {
            const stores = ['messages', 'media', 'contacts', 'groups', 'settings'];
            const tx = this.db.transaction(stores, 'readwrite');
            stores.forEach(s => tx.objectStore(s).clear());
            tx.oncomplete = () => {
                this.storageKey = null;
                resolve();
            };
            tx.onerror = () => resolve();
        });
    },

    async exportDB(){if(!this.db)return;try{UI.showToast('⏳ Экспорт...');const data={contacts:await this.getContacts(),groups:await this.getGroups(),settings:await this._getAll('settings')};const blob=new Blob([JSON.stringify(data)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`SecureBT_Backup_${Date.now()}.json`;a.click();URL.revokeObjectURL(url);UI.showToast('✅ Бэкап сохранен');}catch(e){}},
// ─── Внутренние утилиты ──────────────────────────────────────
    async _initStorageKey() {
        if (!this.db || !crypto.subtle) return;
        const saved = await this._get('settings', 'storageKey');
        if (saved?.key) {
            this.storageKey = saved.key;
            return;
        }
        this.storageKey = await crypto.subtle.generateKey(
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
        await this._put('settings', {
            id: 'storageKey',
            key: this.storageKey,
            ts: Date.now()
        });
    },

    async _encryptJson(data) {
        const bytes = new TextEncoder().encode(JSON.stringify(data));
        return this._encryptBytes(bytes);
    },

    async _decryptJson(payload) {
        const bytes = await this._decryptBytes(payload);
        return JSON.parse(new TextDecoder().decode(bytes));
    },

    async _encryptBytes(bytes) {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv },
            this.storageKey,
            bytes
        );
        return { iv: this._b64(iv), ct: this._b64(ct) };
    },

    async _decryptBytes(payload) {
        const iv = this._unb64(payload.iv);
        const ct = this._unb64(payload.ct);
        const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv },
            this.storageKey,
            ct
        );
        return new Uint8Array(plain);
    },

    _b64(buf) {
        const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
        let s = '';
        for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return btoa(s);
    },

    _unb64(str) {
        const s = atob(str);
        const b = new Uint8Array(s.length);
        for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
        return b;
    },

    _add(store, data) {
        return new Promise((resolve) => {
            if (!this.db) { resolve(null); return; }
            try {
                const tx  = this.db.transaction(store, 'readwrite');
                const req = tx.objectStore(store).add(data);
                req.onsuccess = () => resolve(req.result);
                req.onerror   = () => resolve(null);
            } catch (e) { resolve(null); }
        });
    },

    _put(store, data) {
        return new Promise((resolve) => {
            if (!this.db) { resolve(null); return; }
            try {
                const tx  = this.db.transaction(store, 'readwrite');
                const req = tx.objectStore(store).put(data);
                req.onsuccess = () => resolve(req.result);
                req.onerror   = () => resolve(null);
            } catch (e) { resolve(null); }
        });
    },

    _get(store, key) {
        return new Promise((resolve) => {
            if (!this.db) { resolve(null); return; }
            try {
                const tx  = this.db.transaction(store, 'readonly');
                const req = tx.objectStore(store).get(key);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror   = () => resolve(null);
            } catch (e) { resolve(null); }
        });
    },

    _getAll(store) {
        return new Promise((resolve) => {
            if (!this.db) { resolve([]); return; }
            try {
                const tx  = this.db.transaction(store, 'readonly');
                const req = tx.objectStore(store).getAll();
                req.onsuccess = () => resolve(req.result || []);
                req.onerror   = () => resolve([]);
            } catch (e) { resolve([]); }
        });
    }
};
