'use strict';

const GroupChat = {

    async createGroup() {
        const nameInput = document.getElementById('group-name-input');
        const name = nameInput?.value.trim();
        if (!name) { UI.showToast('Введи название группы'); return; }

        const selected = [];
        document.querySelectorAll('[data-peer][data-selected="1"]')
            .forEach(el => {
                if (el.dataset.peer) selected.push(el.dataset.peer);
            });

        if (!selected.length) {
            UI.showToast('Выбери хотя бы одного участника');
            return;
        }

        const groupId = 'grp_' + CryptoEngine.safeUUID().slice(0, 16);
        const members = [App.myId, ...selected];

        await CryptoEngine.generateGroupKey(groupId);

        const groupData = {
            groupId, name, members,
            myRole: 'admin', adminId: App.myId
        };
        UI.addGroup(groupData);
        await Storage.saveGroup(groupData);

        let sent = 0;
        for (const peerId of selected) {
            try {
                if (await this._sendInviteToPeer(groupId, peerId)) sent++;
            } catch (e) {
                console.warn('Invite error for', peerId, e);
            }
        }

        if (nameInput) nameInput.value = '';
        UI.showScreen('screen-main');
        UI.switchTab('groups');
        UI.showToast(
            `✅ Группа "${name}" · ${sent}/${selected.length} приглашений сейчас`
        );
    },

    async _sendInviteToPeer(groupId, peerId) {
        const group = UI.groups[groupId];
        if (!group || !peerId || peerId === App.myId) return false;
        if (!CryptoEngine.sharedSecrets[peerId]) return false;

        const encryptedKey =
            await CryptoEngine.encryptGroupKeyForPeer(peerId, groupId);

        return await MeshRouter.sendViaMesh('GROUP_INVITE', {
            groupId,
            groupName: group.name,
            encryptedKey,
            members: group.members || [],
            adminId: group.adminId || App.myId
        }, peerId);
    },

    async sendPendingInvitesTo(peerId) {
        if (!peerId || !CryptoEngine.sharedSecrets[peerId]) return;
        for (const group of Object.values(UI.groups)) {
            if (!group?.members?.includes(peerId)) continue;
            if (group.adminId !== App.myId) continue;
            try {
                await this._sendInviteToPeer(group.groupId, peerId);
            } catch (e) {
                console.warn('Pending invite error for', peerId, e);
            }
        }
    },

    // Вызывается из BT._processPacket при GROUP_INVITE
    addGroup(groupData) {
        if (!groupData?.groupId) return;
        UI.addGroup(groupData);
        Storage.saveGroup(groupData);
    },

    async receiveMessage(groupId, senderPeerId, content, type, meta = {}) {
        if (!groupId || !senderPeerId) return;

        const group = UI.groups[groupId];
        if (!group) {
            console.warn('Сообщение для неизвестной группы:', groupId);
            return;
        }

        // Проверяем членство отправителя
        if (group.members && !group.members.includes(senderPeerId)) {
            console.warn('Сообщение от не-участника отклонено:', senderPeerId);
            return;
        }

        let text    = '';
        let blobUrl = null;
        let mediaId = null;

        if (type === 'text') {
            text = typeof content === 'string' ? content : '';
        } else if (content?.blobUrl) {
            blobUrl = content.blobUrl;
            text    = ChatUI._mediaLabel(type, content.duration, content.fileName);
            if (content.blob) mediaId = await Storage.saveMedia(content.blob, type);
        } else if (content?.blob) {
            blobUrl = ChatUI._createBlobUrl(content.blob);
            mediaId = await Storage.saveMedia(content.blob, type);
            text    = ChatUI._mediaLabel(type, content.duration, content.fileName);
        } else if (content?.buf) {
            const blob = new Blob([content.buf], { type: content.mime || '' });
            blobUrl = ChatUI._createBlobUrl(blob);
            mediaId = await Storage.saveMedia(blob, type);
            text    = ChatUI._mediaLabel(type, content.duration, content.fileName);
        }

        const msg = {
            chatId:  groupId,
            messageId: meta.messageId || content?.messageId || CryptoEngine.safeUUID(),
            text, type,
            out:     false,
            ts:      Date.now(),
            status:  'received',
            sender:  senderPeerId,
            blobUrl,
            duration: content?.duration || null,
            fileName: content?.fileName || null,
            fileSize: content?.fileSize || null,
            mime: content?.mime || content?.blob?.type || '',
            mediaId
        };

        await Storage.saveMessage(groupId, msg);

        const { id, isGroup } = ChatUI.currentChat || {};
        if (isGroup && id === groupId) {
            ChatUI._appendMsg(msg);
            ChatUI._trimMessages();
            ChatUI._scrollBottom();
        } else {
            UI.unread[groupId] = (UI.unread[groupId] || 0) + 1;
            const sName = UI.contacts[senderPeerId]?.name ||
                senderPeerId.slice(0, 8);
            UI.showToast(`👥 ${group.name}: ${sName}`);
            if (typeof NotifyManager !== 'undefined') {
                NotifyManager.message(group.name, `${sName}: ${text || ChatUI._mediaLabel(type)}`);
            }
        }

        if (group) group.lastMsg = msg;
        UI.renderGroups();
    }
};

// ══════════════════════════════════════════════════════════════════

const App = {
    myId:         '',
    displayName:  '',
    avatar:       null,
    blurEnabled:  true,
    lockPassword: null,
    blurSuspendedUntil: 0,
    theme: 'theme-dark',
    _initialized: false,

    async _withTimeout(promise, ms, label) {
        let timer;
        try {
            return await Promise.race([
                promise,
                new Promise((_, reject) => {
                    timer = setTimeout(
                        () => reject(new Error((label || 'operation') + ' timeout')),
                        ms
                    );
                })
            ]);
        } finally {
            clearTimeout(timer);
        }
    },

    async init() {
        if (this._initialized) return;

        this._setLoading('Генерация ключей...');
        await this._sleep(300);

        const ok = await this._withTimeout(
            CryptoEngine.generateKeys(),
            10000,
            'crypto init'
        ).catch(e => {
            console.error('Crypto init timeout/error:', e);
            return false;
        });
        if (!ok) {
            this._setLoading('Crypto error. Update Android System WebView or Chrome.');
            return;
        }

        this._setLoading('Инициализация хранилища...');
        await this._withTimeout(Storage.init(), 9000, 'storage init').catch(e => {
            console.warn('Storage init skipped:', e);
            Storage.enabled = false;
            Storage.db = null;
        });
        this.lockPassword = await Storage.getSetting('lockPassword', null);
        const legacyPassword = localStorage.getItem('app_password');
        if (!this.lockPassword && legacyPassword) {
            this.lockPassword = await this._encryptLockChallenge(legacyPassword);
            await Storage.saveSetting('lockPassword', this.lockPassword);
            localStorage.removeItem('app_password');
        }
        this.theme = await Storage.getSetting('theme', 'theme-dark');
        this.applyTheme(this.theme, false);

        this._setLoading('Создание анонимного ID...');
        await this._sleep(150);

        const myKeys = await CryptoEngine.exportPublicKey();
        this.myId = await CryptoEngine.peerIdFromKey(myKeys.ecdh);
        this.displayName = await Storage.getSetting('displayName', null) || this._genId();
        this.avatar = await Storage.getSetting('avatar', null);
        await Storage.saveSetting('displayName', this.displayName);
        MeshRouter.init(this.myId);

        const fp = await CryptoEngine.getFingerprint();

        // textContent — безопасно
        const els = {
            'my-id-display': `${this.displayName} · ${this.myId.slice(0, 10)}`,
            'settings-my-id': this.myId,
            'settings-fp': fp
        };
        Object.entries(els).forEach(([id, val]) => {
            const el = document.getElementById(id);
            if (el) el.textContent = val;
        });
        const nickInput = document.getElementById('settings-display-name');
        if (nickInput) nickInput.value = this.displayName;
        const themeSelect = document.getElementById('settings-theme');
        if (themeSelect) themeSelect.value = this.theme;
        this._refreshOwnAvatar();

        this._setLoading('Загрузка истории...');
        const [contacts, groups] = await Promise.all([
            Storage.getContacts(),
            Storage.getGroups()
        ]);

        for (const c of contacts) {
            if (c?.peerId) {
                UI.contacts[c.peerId] = { ...c, online: false };
                UI.unread[c.peerId]   = 0;
                if (c.verified && c.keys?.ecdh && c.keys?.ecdsa) {
                    try {
                        const derived = await CryptoEngine.peerIdFromKey(c.keys.ecdh);
                        if (derived === c.peerId) {
                            await CryptoEngine.importPeerKey(c.peerId, c.keys);
                            await CryptoEngine.deriveSecret(c.peerId);
                        }
                    } catch (e) {
                        console.warn('Stored contact key restore failed:', c.peerId, e);
                    }
                }
            }
        }
        for (const g of groups) {
            if (g?.groupId) {
                if (g.keyB64) {
                    try { await CryptoEngine.importGroupKey(g.groupId, g.keyB64); }
                    catch (e) { console.warn('Stored group key restore failed:', g.groupId, e); }
                }
                UI.groups[g.groupId] = { ...g };
                UI.unread[g.groupId] = 0;
            }
        }

        UI.renderContacts();
        UI.renderGroups();
        if (typeof NotifyManager !== 'undefined') await NotifyManager.init();

        const size = await Storage.getSize();
        const sizeEl = document.getElementById('storage-size');
        if (sizeEl) sizeEl.textContent = size;

        // Блюр при сворачивании
        document.addEventListener('visibilitychange', () => {
            if (document.hidden && this.blurEnabled) {
                this._showBlurOverlay();
            } else if (!document.hidden) {
                try { window.SecureBTNative?.startBleServer?.(); } catch (_) {}
                if (typeof BT !== 'undefined') BT._backgroundScan?.();
                if (typeof InternetManager !== 'undefined' && InternetManager.enabled &&
                    (!InternetManager.ws || InternetManager.ws.readyState > 1)) {
                    InternetManager.connectSignaling();
                }
            }
        });

        setInterval(()=>{if(typeof BT!=='undefined'&&BT.isSupported()&&BT._backgroundScan){const vc=Object.values(UI.contacts).filter(c=>c.verified).length; const cc=Object.keys(BT.connections).length; if(vc>0&&cc<vc)BT._backgroundScan();}},15000); this._setLoading('Готово! ✅');
        setInterval(() => {
            if (document.hidden) return;
            if (typeof GroupChat === 'undefined') return;
            Object.values(UI.contacts)
                .filter(c => c.verified && CryptoEngine.sharedSecrets[c.peerId])
                .forEach(c => GroupChat.sendPendingInvitesTo(c.peerId).catch(() => {}));
        }, 60000);
        await this._sleep(350);
        UI.showScreen('screen-main');
        this._initialized = true;
        try { window.SecureBTNative?.startBleServer?.(); } catch (_) {}
        if (typeof MediaManager !== 'undefined') MediaManager.init();
        if(typeof InternetManager!=='undefined') InternetManager.init();
        setTimeout(() => BT._backgroundScan?.(), 800);
        if (this.lockPassword) this._showBlurOverlay();

        setTimeout(() => {
            if (!BT.isSupported()) {
                UI.showToast('⚠️ BT: нужен Chrome Android или APK');
            } else {
                UI.showToast('✅ SecureBT готов · ' + this.displayName);
            }
        }, 500);
    },

    async regenerateIdentity() {
        if (!confirm('Сгенерировать новые ключи?\nВсе сессии будут разорваны.')) return;

        Object.keys(BT.connections).forEach(id => BT.disconnect(id));
        BT.connections = {};

        CryptoEngine.clearAll();
        await CryptoEngine.destroyIdentity();
        await CryptoEngine.generateKeys();

        const myKeys = await CryptoEngine.exportPublicKey();
        this.myId = await CryptoEngine.peerIdFromKey(myKeys.ecdh);
        this.displayName = await Storage.getSetting('displayName', null) || this._genId();
        await Storage.saveSetting('displayName', this.displayName);
        MeshRouter.init(this.myId);

        const fp = await CryptoEngine.getFingerprint();
        const mainId = document.getElementById('my-id-display');
        if (mainId) {
            mainId.textContent = `${this.displayName} · ${this.myId.slice(0, 10)}`;
        }
        const settingsId = document.getElementById('settings-my-id');
        if (settingsId) settingsId.textContent = this.myId;
        const fpEl = document.getElementById('settings-fp');
        if (fpEl) fpEl.textContent = fp;

        UI.contacts = {};
        UI.unread   = {};
        UI.renderContacts();

        UI.showToast('✅ Новый ID: ' + this.myId);
    },

    toggleBlur(v) { this.blurEnabled = !!v; },

    suspendBlur(ms = 5000) {
        this.blurSuspendedUntil = Math.max(
            this.blurSuspendedUntil,
            Date.now() + ms
        );
    },

    _showBlurOverlay() {
        if (Date.now() < this.blurSuspendedUntil) return;
        const overlay = document.getElementById('blur-overlay');
        if (!overlay) return;
        const passWrap = document.getElementById('unlock-password-wrap');
        const passInput = document.getElementById('unlock-password');
        const passError = document.getElementById('unlock-password-error');
        if (passWrap) passWrap.classList.toggle('hidden', !this.lockPassword);
        if (passInput) passInput.value = '';
        if (passError) passError.textContent = '';
        overlay.classList.remove('hidden');
        if (this.lockPassword) setTimeout(() => passInput?.focus(), 100);
    },

    async hideBlur() {
        if (this.lockPassword) {
            const input = document.getElementById('unlock-password');
            const error = document.getElementById('unlock-password-error');
            const ok = await this._verifyLockPassword(input?.value || '');
            if (!ok) {
                if (error) error.textContent = 'Неверный пароль';
                return;
            }
        }
        document.getElementById('blur-overlay')?.classList.add('hidden');
    },

    async setLockPassword() {
        const input = document.getElementById('settings-lock-password');
        const pass = input?.value || '';
        if (pass.length < 4) {
            UI.showToast('❌ Пароль минимум 4 символа');
            return;
        }
        const record = await this._encryptLockChallenge(pass);
        await Storage.saveSetting('lockPassword', record);
        this.lockPassword = record;
        if (input) input.value = '';
        UI.showToast('✅ Пароль AES-256 сохранён');
    },

    async clearLockPassword() {
        await Storage.deleteSetting('lockPassword');
        this.lockPassword = null;
        const input = document.getElementById('settings-lock-password');
        if (input) input.value = '';
        UI.showToast('✅ Пароль отключён');
    },

    async _deriveLockKey(pass, saltB64) {
        const material = await crypto.subtle.importKey(
            'raw',
            new TextEncoder().encode(pass),
            'PBKDF2',
            false,
            ['deriveKey']
        );
        return crypto.subtle.deriveKey(
            {
                name: 'PBKDF2',
                salt: CryptoEngine.unb64(saltB64),
                iterations: 150000,
                hash: 'SHA-256'
            },
            material,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
    },

    async _encryptLockChallenge(pass) {
        const salt = CryptoEngine.b64(crypto.getRandomValues(new Uint8Array(16)));
        const ivBytes = crypto.getRandomValues(new Uint8Array(12));
        const key = await this._deriveLockKey(pass, salt);
        const challenge = `securebt-lock-v1:${this.myId || 'pending'}`;
        const ct = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: ivBytes },
            key,
            new TextEncoder().encode(challenge)
        );
        return {
            version: 1,
            cipher: 'AES-256-GCM',
            kdf: 'PBKDF2-SHA256',
            iterations: 150000,
            salt,
            iv: CryptoEngine.b64(ivBytes),
            ct: CryptoEngine.b64(ct)
        };
    },

    async _verifyLockPassword(pass) {
        try {
            const record = this.lockPassword;
            if (!record?.salt || !record?.iv || !record?.ct) return false;
            const key = await this._deriveLockKey(pass, record.salt);
            const plain = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: CryptoEngine.unb64(record.iv) },
                key,
                CryptoEngine.unb64(record.ct)
            );
            return new TextDecoder().decode(plain).startsWith('securebt-lock-v1:');
        } catch (_) {
            return false;
        }
    },

    async setDisplayName(name) {
        const clean = String(name || '').trim().slice(0, 24);
        if (!clean) {
            UI.showToast('❌ Ник не может быть пустым');
            return;
        }
        this.displayName = clean;
        await Storage.saveSetting('displayName', clean);
        const mainId = document.getElementById('my-id-display');
        if (mainId) mainId.textContent = `${clean} · ${this.myId.slice(0, 10)}`;
        UI.showToast('✅ Ник сохранён');
        try {
            await MeshRouter.broadcast('NODE_ANNOUNCE', {
                nodeId: App.myId,
                name: clean,
                avatar: App.avatar || null,
                keys: await CryptoEngine.exportPublicKey()
            });
        } catch (_) {}
    },

    async setAvatarFromFile(file) {
        if (!file) return;
        const blob = await MediaManager._compressImage(file, 128, 0.68);
        const dataUrl = await this._blobToDataUrl(blob);
        this.avatar = dataUrl;
        await Storage.saveSetting('avatar', dataUrl);
        this._refreshOwnAvatar();
        UI.showToast('✅ Аватар сохранён');
        try {
            await MeshRouter.broadcast('NODE_ANNOUNCE', {
                nodeId: App.myId,
                name: App.displayName,
                avatar: dataUrl,
                keys: await CryptoEngine.exportPublicKey()
            });
        } catch (_) {}
    },

    async clearAvatar() {
        this.avatar = null;
        await Storage.deleteSetting('avatar');
        this._refreshOwnAvatar();
        UI.showToast('✅ Аватар удалён');
        try {
            await MeshRouter.broadcast('NODE_ANNOUNCE', {
                nodeId: App.myId,
                name: App.displayName,
                avatar: null,
                keys: await CryptoEngine.exportPublicKey()
            });
        } catch (_) {}
    },

    _refreshOwnAvatar() {
        const preview = document.getElementById('settings-avatar-preview');
        if (preview) UI._fillAvatar(preview, { name: this.displayName, avatar: this.avatar });
    },

    _blobToDataUrl(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    },

    async setTheme(theme) {
        this.applyTheme(theme, true);
    },

    async applyTheme(theme, persist = true) {
        const allowed = [
            'theme-dark',
            'theme-purple',
            'theme-blue',
            'theme-red',
            'theme-green',
            'theme-contrast'
        ];
        this.theme = allowed.includes(theme) ? theme : 'theme-dark';
        document.body.classList.remove(...allowed);
        document.body.classList.add(this.theme);
        if (persist) {
            await Storage.saveSetting('theme', this.theme);
            UI.showToast('✅ Тема применена');
        }
    },

    async nukeAll() {
        if (!confirm(
            '⚠️ УНИЧТОЖИТЬ ВСЕ ДАННЫЕ?\n\n' +
            'Ключи, история, контакты, группы.\n' +
            'Необратимо!'
        )) return;

        // Отключаем соединения
        Object.keys(BT.connections).forEach(id => BT.disconnect(id));
        BT.connections = {};

        // Останавливаем mesh таймеры
        MeshRouter.setEnabled(false);

        // Очищаем крипто
        CryptoEngine.clearAll();
        await CryptoEngine.destroyIdentity();

        // Очищаем хранилище
        await Storage.destroyAll();

        // Очищаем UI
        UI.contacts = {};
        UI.groups   = {};
        UI.unread   = {};

        if (typeof ChatUI !== 'undefined') {
            ChatUI.currentChat = null;
            ChatUI._revokeAll();
        }

        this._initialized = false;

        UI.showScreen('screen-loading');
        setTimeout(() => {
            MeshRouter.setEnabled(true);
            this.init();
        }, 500);
    },

    _genId() {
        const adj = [
            'Swift','Dark','Ghost','Stealth','Shadow',
            'Cyber','Neon','Crypto','Silent','Storm',
            'Iron','Void','Quantum','Lunar','Razor'
        ];
        const noun = [
            'Fox','Wolf','Hawk','Bear','Tiger',
            'Eagle','Panther','Falcon','Lynx','Raven',
            'Viper','Cobra','Drake','Hydra','Phoenix'
        ];
        // Криптобезопасная случайность
        const bytes = crypto.getRandomValues(new Uint8Array(3));
        return adj[bytes[0] % adj.length] +
               noun[bytes[1] % noun.length] +
               (bytes[2] % 1000);
    },

    _setLoading(text) {
        const el = document.getElementById('loading-text');
        if (el) el.textContent = String(text);
    },

    _sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
};

document.addEventListener('DOMContentLoaded', () => App.init());
