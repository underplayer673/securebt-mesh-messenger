'use strict';
const UI = {
    contacts: {},
    groups:   {},
    unread:   {},

    // ─── Экраны ──────────────────────────────────────────────────
    showScreen(id) {
        document.querySelectorAll('.screen').forEach(s => {
            s.classList.remove('active');
        });
        const el = document.getElementById(id);
        if (el) el.classList.add('active');
    },

    switchTab(tab) {
        document.querySelectorAll('.tab').forEach(t => {
            t.classList.toggle('active', t.dataset.tab === tab);
        });
        document.querySelectorAll('.tab-content').forEach(c => {
            c.classList.remove('active');
        });
        const content = document.getElementById('tab-' + tab);
        if (content) content.classList.add('active');
    },

    // ─── Контакты ────────────────────────────────────────────────
    // conn содержит: { peerId, name, verified, deviceId? device? }
    addContact(conn) {
        if (!conn?.peerId) return;

        // Поддерживаем оба формата (нативный и web)
        const deviceId = conn.deviceId || conn.device?.id || conn.peerId;

        const existing = this.contacts[conn.peerId] || {};
        this.contacts[conn.peerId] = {
            peerId:   conn.peerId,
            deviceId: deviceId,
            name:     conn.name     || existing.name || 'Контакт',
            verified: !!conn.verified,
            online:   true,
            lastMsg:  existing.lastMsg || null,
            avatar:   conn.avatar || existing.avatar || null
        };
        this.unread[conn.peerId] = this.unread[conn.peerId] || 0;
        this.renderContacts();
        if (typeof ChatUI !== 'undefined' &&
            ChatUI.currentChat?.id === conn.peerId &&
            !ChatUI.currentChat?.isGroup) {
            const nameEl = document.getElementById('chat-peer-name');
            const avatarEl = document.getElementById('chat-avatar');
            if (nameEl) nameEl.textContent = this.contacts[conn.peerId].name;
            if (avatarEl) this._fillAvatar(avatarEl, this.contacts[conn.peerId]);
        }

        // Сохраняем в хранилище
        Storage.saveContact(this.contacts[conn.peerId]);
        if (conn.verified && typeof InternetManager !== 'undefined' && InternetManager.enabled) {
            InternetManager.initiateConnection(conn.peerId).catch(() => {});
        }
    },

    renderContacts() {
        const list = document.getElementById('contacts-list');
        if (!list) return;

        const ids = Object.keys(this.contacts);
        if (!ids.length) {
            list.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">📡</div>
                    <p>Нет контактов</p>
                    <small>Перейди в "Сеть" для поиска</small>
                </div>`;
            return;
        }

        // Очищаем и строим через DOM (без innerHTML с данными пользователя)
        list.innerHTML = '';
        ids.forEach(peerId => {
            const c = this.contacts[peerId];
            if (!c) return;
            const item = this._createContactItem(c);
            list.appendChild(item);
        });
    },

    _createContactItem(c) {
        const item = document.createElement('div');
        item.className = 'contact-item';

        // Avatar
        const avatar = document.createElement('div');
        avatar.className = 'avatar' + (c.online ? '' : ' offline');
        this._fillAvatar(avatar, c);

        // Verified badge
        if (!c.verified) {
            const badge = document.createElement('span');
            badge.style.cssText = 'position:absolute;top:-2px;right:-2px;font-size:10px';
            badge.textContent = '⚠️';
            avatar.style.position = 'relative';
            avatar.appendChild(badge);
        }

        // Info
        const info = document.createElement('div');
        info.className = 'item-info';

        const name = document.createElement('div');
        name.className = 'item-name';
        name.textContent = c.name || 'Контакт'; // textContent = безопасно

        const sub = document.createElement('div');
        sub.className = 'item-sub';
        sub.textContent = c.lastMsg
            ? this._lastMsgPreview(c.lastMsg)
            : '🔐 Зашифрованный канал';

        info.appendChild(name);
        info.appendChild(sub);

        // Meta
        const meta = document.createElement('div');
        meta.className = 'item-meta';

        if (c.lastMsg) {
            const time = document.createElement('span');
            time.className = 'item-time';
            time.textContent = this._timeStr(c.lastMsg.ts);
            meta.appendChild(time);
        }

        const unread = this.unread[c.peerId] || 0;
        if (unread > 0) {
            const badge = document.createElement('span');
            badge.className = 'unread-badge';
            badge.textContent = unread > 99 ? '99+' : unread;
            meta.appendChild(badge);
        }

        item.appendChild(avatar);
        item.appendChild(info);
        item.appendChild(meta);

        // Клик — используем addEventListener, не onclick
        item.addEventListener('click', () => {
            // ChatUI может быть ещё не загружен
            if (typeof ChatUI !== 'undefined') {
                ChatUI.openChat(c.peerId, false);
            }
        });

        return item;
    },

    // ─── Группы ──────────────────────────────────────────────────
    addGroup(group) {
        if (!group?.groupId) return;
        this.groups[group.groupId] = {
            groupId: group.groupId,
            name:    group.name    || 'Группа',
            members: group.members || [],
            myRole:  group.myRole  || 'member',
            adminId: group.adminId || null,
            lastMsg: null
        };
        this.unread[group.groupId] = 0;
        this.renderGroups();
    },

    renderGroups() {
        const list = document.getElementById('groups-list');
        if (!list) return;

        const ids = Object.keys(this.groups);
        if (!ids.length) {
            list.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">👥</div>
                    <p>Нет групп</p>
                    <small>Создай группу или получи приглашение</small>
                </div>`;
            return;
        }

        list.innerHTML = '';
        ids.forEach(groupId => {
            const g = this.groups[groupId];
            if (!g) return;
            const item = this._createGroupItem(g);
            list.appendChild(item);
        });
    },

    _createGroupItem(g) {
        const item = document.createElement('div');
        item.className = 'group-item';

        const avatar = document.createElement('div');
        avatar.className = 'avatar group-avatar';
        avatar.textContent = '👥';

        const info = document.createElement('div');
        info.className = 'item-info';

        const name = document.createElement('div');
        name.className = 'item-name';
        name.textContent = g.name || 'Группа';

        const sub = document.createElement('div');
        sub.className = 'item-sub';
        sub.textContent = g.lastMsg
            ? this._lastMsgPreview(g.lastMsg)
            : `${(g.members || []).length} участников`;

        info.appendChild(name);
        info.appendChild(sub);

        const meta = document.createElement('div');
        meta.className = 'item-meta';

        const unread = this.unread[g.groupId] || 0;
        if (unread > 0) {
            const badge = document.createElement('span');
            badge.className = 'unread-badge';
            badge.textContent = unread > 99 ? '99+' : unread;
            meta.appendChild(badge);
        }

        item.appendChild(avatar);
        item.appendChild(info);
        item.appendChild(meta);

        item.addEventListener('click', () => {
            if (typeof ChatUI !== 'undefined') {
                ChatUI.openChat(g.groupId, true);
            }
        });

        return item;
    },

    _fillAvatar(el, entity) {
        el.textContent = '';
        el.style.backgroundImage = '';
        if (entity?.avatar) {
            el.classList.add('avatar-photo');
            el.style.backgroundImage = `url("${entity.avatar}")`;
            return;
        }
        el.classList.remove('avatar-photo');
        el.textContent = (entity?.name || '?').slice(0, 2).toUpperCase();
    },

    // ─── Создание группы ─────────────────────────────────────────
    showCreateGroup() {
        const wrap = document.getElementById('group-members-select');
        if (!wrap) return;

        wrap.innerHTML = '';
        const contacts = Object.values(this.contacts)
            .filter(c => c.verified)
            .sort((a, b) => {
                if (!!b.online !== !!a.online) return b.online ? 1 : -1;
                return (a.name || '').localeCompare(b.name || '', 'ru');
            });

        if (!contacts.length) {
            const row = document.createElement('div');
            row.className = 'setting-row';
            row.textContent = 'Нет верифицированных контактов';
            wrap.appendChild(row);
        } else {
            contacts.forEach(c => {
                const item = document.createElement('div');
                item.className = 'member-select-item';
                item.dataset.peer     = c.peerId;
                item.dataset.selected = '0';

                const check = document.createElement('span');
                check.className = 'member-check';
                check.textContent = '⬜';

                const nameEl = document.createElement('span');
                nameEl.textContent = (c.name || c.peerId) +
                    (c.online ? ' · онлайн' : ' · оффлайн');

                item.appendChild(check);
                item.appendChild(nameEl);

                item.addEventListener('click', () => {
                    const sel = item.dataset.selected === '1';
                    item.dataset.selected = sel ? '0' : '1';
                    check.textContent = sel ? '⬜' : '✅';
                });

                wrap.appendChild(item);
            });
        }

        this.showScreen('screen-create-group');
    },

    // ─── Mesh визуализация ───────────────────────────────────────
    renderMeshVisual(nodes) {
        const wrap = document.getElementById('mesh-visual');
        if (!wrap) return;

        // Удаляем только узлы и линии, не центр
        wrap.querySelectorAll('.mesh-node, .mesh-line').forEach(el =>
            el.remove()
        );

        const nodeList = Object.entries(nodes).filter(
            ([id]) => id !== (typeof App !== 'undefined' ? App.myId : '')
        );
        if (!nodeList.length) return;

        const cx = 100, cy = 100, r = 75;

        nodeList.forEach(([nodeId, info], i) => {
            const angle = (i / nodeList.length) * Math.PI * 2 - Math.PI / 2;
            const x     = cx + r * Math.cos(angle);
            const y     = cy + r * Math.sin(angle);
            const dx    = x - cx, dy = y - cy;
            const len   = Math.sqrt(dx * dx + dy * dy);
            const ang   = Math.atan2(dy, dx) * 180 / Math.PI;

            // Линия
            const line = document.createElement('div');
            line.className  = 'mesh-line';
            line.style.cssText =
                `left:${cx}px;top:${cy}px;width:${len}px;` +
                `transform:rotate(${ang}deg);`;
            wrap.appendChild(line);

            // Узел
            const node = document.createElement('div');
            node.className = 'mesh-node';
            node.style.cssText = `left:${x - 20}px;top:${y - 20}px;`;
            node.title = `${nodeId} · ${info.hops || 0} хоп(ов)`;

            const label = document.createElement('span');
            label.textContent = nodeId.slice(-2);
            node.appendChild(label);

            if (info.hops > 1) {
                const hopBadge = document.createElement('div');
                hopBadge.className   = 'mesh-hop-badge';
                hopBadge.textContent = info.hops + '🔗';
                node.appendChild(hopBadge);
            }

            node.addEventListener('click', () => {
                this.showToast(`Узел: ${nodeId} · ${info.hops} хоп(ов)`);
            });

            wrap.appendChild(node);
        });
    },

    // ─── События ─────────────────────────────────────────────────
    onDisconnect(conn) {
        if (!conn) return;
        // Поддерживаем оба формата conn
        const peerId = conn.peerId;
        if (peerId && this.contacts[peerId]) {
            this.contacts[peerId].online = false;
            this.renderContacts();
        }
        // Обновляем статус в открытом чате
        if (typeof ChatUI !== 'undefined' &&
            ChatUI.currentChat?.id === peerId) {
            const statusEl = document.getElementById('chat-peer-status');
            if (statusEl) {
                statusEl.textContent  = '⚫ оффлайн';
                statusEl.style.color  = '#888';
            }
        }
    },

    backFromChat() {
        if (typeof ChatUI !== 'undefined') {
            ChatUI.currentChat = null;
        }
        this.showScreen('screen-main');
    },

    showChatInfo() {
        if (typeof ChatUI === 'undefined') return;
        const chat = ChatUI.currentChat;
        if (!chat) return;

        if (chat.isGroup) {
            const g = this.groups[chat.id];
            if (g) {
                this.showToast(
                    `Группа: ${g.name} · ${g.members.length} уч.`
                );
            }
        } else {
            const c = this.contacts[chat.id];
            if (c) {
                this.showToast(
                    `${c.name} · ${c.verified ? '✅ Верифицирован' : '⚠️ Нет'}`
                );
            }
        }
    },

    // ─── Toast ───────────────────────────────────────────────────
    showToast(msg, ms = 2800) {
        const t = document.getElementById('toast');
        if (!t) return;
        t.textContent = String(msg).slice(0, 100); // textContent = безопасно
        t.classList.remove('hidden');
        clearTimeout(this._toastTimer);
        this._toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
    },

    // ─── Утилиты ─────────────────────────────────────────────────
    _lastMsgPreview(msg) {
        if (!msg) return '';
        const icons = {
            text: '', image: '📷 ', video: '🎥 ',
            voice: '🎤 ', circle: '⭕ ', file: '📁 '
        };
        const prefix = (msg.out ? '➤ ' : '') + (icons[msg.type] || '');
        if (msg.type === 'text') {
            return prefix + (msg.text || '').slice(0, 35);
        }
        return prefix + (msg.text || msg.type || '');
    },

    _timeStr(ts) {
        if (!ts) return '';
        const d   = new Date(ts);
        const now = new Date();
        if (d.toDateString() === now.toDateString()) {
            return d.toLocaleTimeString('ru', {
                hour: '2-digit', minute: '2-digit'
            });
        }
        return d.toLocaleDateString('ru', {
            day: '2-digit', month: '2-digit'
        });
    }
};
