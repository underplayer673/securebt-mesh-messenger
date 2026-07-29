'use strict';
const ChatUI = {
    currentChat:      null,
    typingTimer:      null,
    _typingHideTimer: null,
    _blobUrls:        [],
    MAX_BLOB_URLS:    150,
    MAX_MSGS_IN_DOM:  100,
    _localSeq:        0,
    _mediaSending:    false,

    // ─── Blob URL менеджмент ──────────────────────────────────────
    _createBlobUrl(blob) {
        if (!blob) return null;
        const url = URL.createObjectURL(blob);
        this._blobUrls.push(url);
        if (this._blobUrls.length > this.MAX_BLOB_URLS) {
            const old = this._blobUrls.splice(0, 30);
            old.forEach(u => { try { URL.revokeObjectURL(u); } catch(_){} });
        }
        return url;
    },

    _revokeAll() {
        this._blobUrls.forEach(u => {
            try { URL.revokeObjectURL(u); } catch (_) {}
        });
        this._blobUrls = [];
    },

    // ─── Открытие чата ───────────────────────────────────────────
    async openChat(id, isGroup) {
        if (!id) return;
        this.currentChat = { id, isGroup: !!isGroup };

        const entity = isGroup ? UI.groups[id] : UI.contacts[id];
        const name   = entity?.name || id.slice(0, 12);

        // Обновляем заголовок (через textContent — безопасно)
        const nameEl   = document.getElementById('chat-peer-name');
        const avatarEl = document.getElementById('chat-avatar');
        const statusEl = document.getElementById('chat-peer-status');

        if (nameEl)   nameEl.textContent   = name;
        if (avatarEl) UI._fillAvatar(avatarEl, entity || { name });

        if (isGroup) {
            const cnt = UI.groups[id]?.members?.length || 0;
            if (statusEl) {
                statusEl.textContent = `👥 ${cnt} участников`;
                statusEl.style.color = '';
            }
        } else {
            const online = UI.contacts[id]?.online ?? false;
            if (statusEl) {
                statusEl.textContent = online ? '🔐 онлайн' : '⚫ оффлайн';
                statusEl.style.color = online ? '' : '#888';
            }
        }

        // Сбрасываем непрочитанные
        UI.unread[id] = 0;
        UI.renderContacts();
        UI.renderGroups();

        // Загружаем историю
        const messages = await Storage.getMessages(id, this.MAX_MSGS_IN_DOM);
        this._renderHistory(messages);

        UI.showScreen('screen-chat');
        setTimeout(() => {
            document.getElementById('message-input')?.focus();
            this._scrollBottom();
        }, 150);
    },

    _renderHistory(messages) {
        const container = document.getElementById('messages-container');
        if (!container) return;
        container.innerHTML =
            '<div class="system-msg">🔐 E2E · AES-256-GCM</div>';

        let lastDate = null;
        messages.forEach(msg => {
            const dateStr = new Date(msg.ts || 0).toDateString();
            if (dateStr !== lastDate) {
                lastDate = dateStr;
                const sep = document.createElement('div');
                sep.className   = 'date-separator';
                sep.textContent = new Date(msg.ts || 0)
                    .toLocaleDateString('ru', {
                        day: 'numeric', month: 'long'
                    });
                container.appendChild(sep);
            }
            // История из Storage не содержит blobUrl — показываем плейсхолдер
            container.appendChild(this._createMsgEl(msg));
        });
        this._scrollBottom();
    },

    // ─── Отправка текста ─────────────────────────────────────────
    async sendMessage() {
        const chat = this.currentChat;
        if (!chat?.id) return;

        if (MediaManager.pendingMedia) {
            if (this._mediaSending) {
                UI.showToast('⏳ Дождитесь окончания текущей отправки');
                return;
            }
            const pending = MediaManager.pendingMedia;
            MediaManager.clearPreview();
            this._mediaSending = true;
            (async () => {
                try {
                    await this._sendMedia(chat.id, chat.isGroup, pending);
                } catch (e) {
                    console.error('media background send error:', e);
                } finally {
                    this._mediaSending = false;
                }
            })();
            return;
        }

        const input = document.getElementById('message-input');
        if (!input) return;
        const text = input.value.trim();
        if (!text) return;

        input.value = '';
        this._toggleSendVoice(false);

        const msg = {
            chatId: chat.id,
            messageId: CryptoEngine.safeUUID(),
            text,
            type:   'text',
            out:    true,
            ts:     Date.now(),
            status: 'sending'
        };

        this._appendMsg(msg);
        this._scrollBottom();

        try {
            let ok = false;
            // Пробуем Bluetooth
            if (chat.isGroup) {
                ok = await BT.sendGroupMessage(chat.id, text, 'text', msg.messageId);
            } else {
                ok = await BT.sendMessage(chat.id, text, 'text', msg.messageId);
            }
            // Если BT не доставил — пробуем через интернет
            if (!ok && typeof InternetManager !== 'undefined' && InternetManager.enabled) {
                if (chat.isGroup) {
                    ok = await (async () => {
                        const payload = await CryptoEngine.encrypt(chat.id, text, true);
                        return InternetManager.broadcastRaw(
                            MeshRouter.createPacket('GROUP_MSG', {
                                groupId: chat.id, payload, type: 'text', messageId: msg.messageId
                            })
                        );
                    })();
                } else {
                    const payload = await CryptoEngine.encrypt(chat.id, text, false);
                    ok = InternetManager.sendRaw(
                        chat.id,
                        MeshRouter.createPacket(
                            'MSG', { payload, type: 'text', messageId: msg.messageId }, chat.id
                        )
                    );
                }
            }
            this._updateMsgStatus(msg, ok ? 'sent' : 'error');
            if (!ok) UI.showToast('❌ Не удалось отправить (нет связи)');
        } catch (e) {
            this._updateMsgStatus(msg, 'error');
            UI.showToast('❌ ' + e.message);
        }

        await Storage.saveMessage(chat.id, msg);
        this._updateLastMsg(chat.id, chat.isGroup, msg);
    },

    // ─── Отправка медиа ──────────────────────────────────────────
    async _sendMedia(id, isGroup, pending = MediaManager.pendingMedia) {
        if (!pending) return;

        const { blob, type, name, size, duration } = pending;

        const blobUrl = this._createBlobUrl(blob);
        const msg = {
            chatId:   id,
            messageId: CryptoEngine.safeUUID(),
            type,
            text:     this._mediaLabel(type, duration, name),
            out:      true,
            ts:       Date.now(),
            status:   'sending',
            blobUrl,
            duration: duration || null,
            fileName: name     || null,
            fileSize: size     || null,
            mime:     blob.type || ''
        };

        this._appendMsg(msg);
        this._scrollBottom();

        try {
            if (typeof App !== 'undefined') App.suspendBlur(15000);
            const mediaId = await Storage.saveMedia(blob, type);
            msg.mediaId   = mediaId;

            if (isGroup) {
                const ok = await BT.sendGroupMedia(id, blob, type, {
                    name, size, duration, messageId: msg.messageId
                });
                if (!ok) throw new Error('Media send failed');
            } else {
                const ok = await BT.sendMedia(id, blob, type, {
                    name, size, duration, messageId: msg.messageId
                });
                if (!ok) throw new Error('Media send failed');
            }
            this._updateMsgStatus(msg, 'sent');
        } catch (e) {
            this._updateMsgStatus(msg, 'error');
            UI.showToast('❌ ' + e.message);
        }

        await Storage.saveMessage(id, msg);
        this._updateLastMsg(id, isGroup, msg);
    },

    // ─── Получение сообщения ─────────────────────────────────────
    pinLocalMessage(msg, broadcast=true) {
        const bar = document.getElementById('pinned-msg-bar');
        const text = document.getElementById('pinned-msg-text');
        if(bar && text) {
            bar.classList.remove('hidden');
            let prevText = msg.text || '';
            if(msg.type === 'image') prevText = 'Фото';
            if(msg.type === 'video') prevText = 'Видео';
            if(msg.type === 'voice') prevText = 'Голосовое';
            if(msg.type === 'circle') prevText = 'Кружочек';
            if(msg.type === 'file') prevText = 'Файл';
            text.textContent = '📌 Закреп: ' + prevText.slice(0, 50);
        }
        if(broadcast && this.currentChat) {
            const data = { text: msg.text, type: msg.type, groupId: this.currentChat.isGroup ? this.currentChat.id : null };
            if(this.currentChat.isGroup) {
                MeshRouter.broadcast('GROUP_PIN', data);
            } else {
                MeshRouter.sendViaMesh('PIN_MSG', data, this.currentChat.id);
            }
            UI.showToast('📌 Сообщение закреплено');
        }
    },
    async receiveMessage(peerId, content, type = 'text', meta = {}) {
        if (!peerId) return;

        let text    = '';
        let blobUrl = null;
        let mediaId = null;

        if (type === 'text') {
            text = typeof content === 'string' ? content : '';
        } else if (content?.blobUrl) {
            blobUrl = content.blobUrl;
            text    = this._mediaLabel(
                type, content.duration, content.fileName
            );
            if (content.blob) mediaId = await Storage.saveMedia(content.blob, type);
        } else if (content?.blob) {
            blobUrl = this._createBlobUrl(content.blob);
            mediaId = await Storage.saveMedia(content.blob, type);
            text    = this._mediaLabel(
                type, content.duration, content.fileName
            );
        } else if (content?.buf) {
            const blob = new Blob([content.buf], {
                type: content.mime || ''
            });
            blobUrl = this._createBlobUrl(blob);
            mediaId = await Storage.saveMedia(blob, type);
            text    = this._mediaLabel(
                type, content.duration, content.fileName
            );
        }

        const msg = {
            chatId: peerId,
            messageId: meta.messageId || content?.messageId || CryptoEngine.safeUUID(),
            text,
            type,
            out:    false,
            ts:     Date.now(),
            status: 'received',
            blobUrl,
            sender: peerId,
            duration: content?.duration || null,
            fileName: content?.fileName || null,
            fileSize: content?.fileSize || null,
            mime: content?.mime || content?.blob?.type || '',
            mediaId
        };

        await Storage.saveMessage(peerId, msg);

        // Показываем в чате только если он открыт и это личный чат
        if (this.currentChat?.id === peerId && !this.currentChat?.isGroup) {
            this._appendMsg(msg);
            this._trimMessages();
            this._scrollBottom();
        } else {
            UI.unread[peerId] = (UI.unread[peerId] || 0) + 1;
            const peerName = UI.contacts[peerId]?.name || peerId.slice(0, 8);
            UI.showToast(`💬 ${peerName}: ${text.slice(0, 30)}`);
            if (typeof NotifyManager !== 'undefined') {
                NotifyManager.message(peerName, text || this._mediaLabel(type));
            }
        }

        this._updateLastMsg(peerId, false, msg);
        UI.renderContacts();
    },

    // ─── Typing ──────────────────────────────────────────────────
    onTyping() {
        const input = document.getElementById('message-input');
        const has   = (input?.value.trim().length > 0) ||
                      !!MediaManager.pendingMedia;
        this._toggleSendVoice(has);

        if (!this.currentChat || this.currentChat.isGroup) return;
        clearTimeout(this.typingTimer);
        this.typingTimer = setTimeout(() => {
            if (this.currentChat?.id) {
                MeshRouter.sendViaMesh('TYPING', {}, this.currentChat.id)
                    .catch(() => {});
            }
        }, 500);
    },

    showTyping(peerId) {
        if (this.currentChat?.id !== peerId) return;
        const container = document.getElementById('messages-container');
        if (!container) return;

        let typer = document.getElementById('typing-indicator');
        if (!typer) {
            typer = document.createElement('div');
            typer.id        = 'typing-indicator';
            typer.className = 'typing-indicator';
            for (let i = 0; i < 3; i++) {
                const d = document.createElement('div');
                d.className = 'typing-dot';
                typer.appendChild(d);
            }
            container.appendChild(typer);
        }
        this._scrollBottom();
        clearTimeout(this._typingHideTimer);
        this._typingHideTimer = setTimeout(() => {
            document.getElementById('typing-indicator')?.remove();
        }, 3000);
    },

    // ─── DOM ─────────────────────────────────────────────────────
    _appendMsg(msg) {
        const container = document.getElementById('messages-container');
        if (!container) return;
        this._ensureLocalId(msg);
        document.getElementById('typing-indicator')?.remove();
        container.appendChild(this._createMsgEl(msg));
        this._trimMessages();
    },

    _trimMessages() {
        const container = document.getElementById('messages-container');
        if (!container) return;
        const msgs = container.querySelectorAll('.message');
        if (msgs.length > this.MAX_MSGS_IN_DOM) {
            const excess = msgs.length - this.MAX_MSGS_IN_DOM;
            for (let i = 0; i < excess; i++) msgs[i].remove();
        }
    },

    _createMsgEl(msg) {
        this._ensureLocalId(msg);
        const wrap = document.createElement('div');
        wrap.className = `message ${msg.out ? 'out' : 'in'}`;
        wrap.dataset.localMsgId = msg.localId;
        if (msg.messageId) wrap.dataset.messageId = msg.messageId;

        // Имя отправителя (в группах)
        if (!msg.out && msg.sender) {
            const senderEl = document.createElement('div');
            senderEl.className   = 'message-sender';
            senderEl.textContent =
                UI.contacts[msg.sender]?.name || msg.sender.slice(0, 8);
            wrap.appendChild(senderEl);
        }

        // Bubble
        const bubble = document.createElement('div');
        bubble.className = 'message-bubble';
        this._fillBubble(bubble, msg);
        bubble.addEventListener('dblclick', () => ChatUI.pinLocalMessage(msg));
        wrap.appendChild(bubble);

        // Время
        const timeEl = document.createElement('div');
        timeEl.className = 'message-time';
        const timeStr = new Date(msg.ts || 0).toLocaleTimeString('ru', {
            hour: '2-digit', minute: '2-digit'
        });
        timeEl.textContent = timeStr;
        if (msg.out) {
            const st = document.createElement('span');
            st.className   = 'msg-status';
            st.textContent = ' ' + this._statusIcon(msg.status);
            timeEl.appendChild(st);
        }
        wrap.appendChild(timeEl);

        const actions = document.createElement('div');
        actions.className = 'message-actions';

        if ((msg.type || 'text') === 'text') {
            actions.appendChild(this._createMessageAction(
                'Копировать',
                'copy',
                () => this.copyMessageText(msg.text || '')
            ));
        }

        if (msg.out) {
            actions.appendChild(this._createMessageAction(
                'Удалить у себя',
                'delete-local',
                () => this.deleteMessage(msg, false)
            ));
            actions.appendChild(this._createMessageAction(
                'Удалить у всех',
                'delete-all',
                () => this.deleteMessage(msg, true)
            ));
        }

        if (actions.childElementCount) wrap.appendChild(actions);

        return wrap;
    },

    _createMessageAction(label, action, handler) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `message-action message-action-${action}`;
        button.textContent = label;
        button.addEventListener('click', event => {
            event.stopPropagation();
            Promise.resolve(handler()).catch(error => {
                console.error('message action failed:', error);
                UI.showToast('❌ ' + (error?.message || 'Ошибка'));
            });
        });
        return button;
    },

    async copyMessageText(text) {
        const value = String(text || '');
        if (!value) return;

        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(value);
            } else {
                const input = document.createElement('textarea');
                input.value = value;
                input.setAttribute('readonly', '');
                input.style.position = 'fixed';
                input.style.opacity = '0';
                document.body.appendChild(input);
                let copied = false;
                try {
                    input.select();
                    copied = document.execCommand('copy');
                } finally {
                    input.remove();
                }
                if (!copied) throw new Error('Не удалось скопировать');
            }
            UI.showToast('📋 Скопировано');
        } catch (error) {
            console.error('copy message failed:', error);
            UI.showToast('❌ Не удалось скопировать');
            return false;
        }
        return true;
    },

    async deleteMessage(msg, forEveryone = false) {
        if (!msg?.chatId) {
            UI.showToast('❌ Сообщение не найдено');
            return false;
        }

        if (forEveryone && !msg.messageId) {
            UI.showToast('❌ Старое сообщение можно удалить только у себя');
            return false;
        }

        if (forEveryone && !window.confirm('Удалить сообщение у всех?')) {
            return false;
        }

        try {
            if (forEveryone) {
                if (typeof BT?.deleteMessage !== 'function') {
                    throw new Error('Удаление у всех недоступно');
                }
                const sent = await BT.deleteMessage(
                    msg.chatId,
                    msg,
                    !!this.currentChat?.isGroup
                );
                if (sent === false) throw new Error('Не удалось отправить удаление');
            }

            if (typeof Storage?.deleteMessage !== 'function') {
                throw new Error('Удаление из хранилища недоступно');
            }
            await Storage.deleteMessage(msg.chatId, msg);

            if (msg.localId) {
                const nodes = document.querySelectorAll('.message');
                for (const node of nodes) {
                    if (node.dataset.localMsgId === msg.localId) {
                        node.remove();
                        break;
                    }
                }
            }

            UI.showToast(forEveryone ? '🗑 Удалено у всех' : '🗑 Удалено у себя');
            return true;
        } catch (error) {
            UI.showToast('❌ ' + (error?.message || 'Не удалось удалить'));
            return false;
        }
    },

    async applyRemoteDelete(chatId, messageId, senderPeerId) {
        if (!chatId || !messageId || !senderPeerId) return false;
        const messages = await Storage.getMessages(chatId, 500);
        const msg = messages.find(item =>
            item.messageId === messageId && !item.out && item.sender === senderPeerId
        );
        if (!msg) return false;
        await Storage.deleteMessage(chatId, msg);
        document.querySelectorAll('.message').forEach(node => {
            if (node.dataset.messageId === messageId) node.remove();
        });
        UI.showToast('🗑 Сообщение удалено отправителем');
        return true;
    },

    // Безопасное заполнение bubble (только через DOM API)
    _fillBubble(bubble, msg) {
        const url = msg.blobUrl || null;

        switch (msg.type) {
            case 'image':
                if (url) {
                    const img     = document.createElement('img');
                    img.className = 'msg-image';
                    img.src       = url;
                    img.loading   = 'lazy';
                    img.alt       = 'Фото';
                    img.addEventListener('click', () =>
                        UiMedia.openImage(url));
                    bubble.appendChild(img);
                } else {
                    this._fillStoredMediaPlaceholder(bubble, msg, '📷 Фото');
                }
                break;

            case 'video':
                if (url) {
                    const video       = document.createElement('video');
                    video.className   = 'msg-video';
                    video.src         = url;
                    video.controls    = true;
                    video.playsInline = true;
                    bubble.appendChild(video);
                } else {
                    this._fillStoredMediaPlaceholder(bubble, msg, '🎥 Видео');
                }
                break;

            case 'voice': {
                const wrap = document.createElement('div');
                wrap.className = 'msg-audio';

                const playBtn = document.createElement('span');
                playBtn.className   = 'audio-play-btn';
                playBtn.textContent = '▶️';

                const waveDiv = document.createElement('div');
                waveDiv.className = 'audio-waveform';
                waveDiv.innerHTML = this._waveform(); // только spans с height

                const dur = document.createElement('span');
                dur.className   = 'audio-duration';
                dur.textContent = this._durStr(msg.duration);

                wrap.appendChild(playBtn);
                wrap.appendChild(waveDiv);
                wrap.appendChild(dur);

                if (url) {
                    wrap.style.cursor = 'pointer';
                    wrap.addEventListener('click', () =>
                        UiMedia.playAudio(url, wrap));
                } else if (msg.mediaId) {
                    wrap.style.cursor = 'pointer';
                    wrap.addEventListener('click', async () => {
                        const loadedUrl = await this._loadStoredMediaUrl(msg);
                        if (loadedUrl) UiMedia.playAudio(loadedUrl, wrap);
                    });
                }
                bubble.appendChild(wrap);
                break;
            }

            case 'circle':
                if (url) {
                    const video       = document.createElement('video');
                    video.className   = 'msg-circle';
                    video.src         = url;
                    video.loop        = true;
                    video.playsInline = true;
                    video.addEventListener('click', () =>
                        video.paused ? video.play() : video.pause());
                    bubble.appendChild(video);
                } else {
                    this._fillStoredMediaPlaceholder(bubble, msg, '⭕ Кружочек');
                }
                break;

            case 'file': {
                const wrap = document.createElement('div');
                wrap.className = 'msg-file';

                const icon = document.createElement('span');
                icon.className   = 'msg-file-icon';
                icon.textContent = '📁';

                const info  = document.createElement('div');
                info.className = 'msg-file-info';

                const fname = document.createElement('div');
                fname.className   = 'msg-file-name';
                fname.textContent = msg.fileName || 'Файл';

                const fsize = document.createElement('div');
                fsize.className   = 'msg-file-size';
                fsize.textContent = msg.fileSize
                    ? MediaManager._formatSize(msg.fileSize) : '';

                info.appendChild(fname);
                info.appendChild(fsize);

                const arrow = document.createElement('span');
                arrow.textContent = '⬇️';

                wrap.appendChild(icon);
                wrap.appendChild(info);
                wrap.appendChild(arrow);

                if (url) {
                    wrap.style.cursor = 'pointer';
                    wrap.addEventListener('click', () =>
                        UiMedia.downloadFile(url, msg.fileName || 'file', msg.mime || ''));
                } else if (msg.mediaId) {
                    wrap.style.cursor = 'pointer';
                    wrap.addEventListener('click', async () => {
                        const loadedUrl = await this._loadStoredMediaUrl(msg);
                        if (loadedUrl) {
                            UiMedia.downloadFile(loadedUrl, msg.fileName || 'file', msg.mime || '');
                        }
                    });
                }
                bubble.appendChild(wrap);
                break;
            }

            default:
                this._fillRichText(bubble, msg.text || '');
                break;
        }
    },

    // ─── Утилиты ─────────────────────────────────────────────────
    _fillStoredMediaPlaceholder(bubble, msg, label) {
        bubble.textContent = label;
        if (!msg.mediaId) return;
        bubble.style.cursor = 'pointer';
        bubble.title = 'Открыть из хранилища';
        bubble.addEventListener('click', async () => {
            const url = await this._loadStoredMediaUrl(msg);
            if (!url) return;
            if (msg.type === 'image') UiMedia.openImage(url);
            else if (msg.type === 'video' || msg.type === 'circle') UiMedia.openVideo(url);
            else if (msg.type === 'voice') UiMedia.playAudio(url, bubble);
            else if (msg.type === 'file') UiMedia.downloadFile(url, msg.fileName || 'file', msg.mime || '');
        });
    },

    async _loadStoredMediaUrl(msg) {
        if (msg.blobUrl) return msg.blobUrl;
        if (!msg.mediaId) {
            UI.showToast('Файл не найден в хранилище');
            return null;
        }
        const item = await Storage.getMedia(msg.mediaId);
        if (!item?.blob) {
            UI.showToast('Файл не найден в хранилище');
            return null;
        }
        msg.blobUrl = this._createBlobUrl(item.blob);
        msg.mime = item.blob.type || item.type || msg.mime || '';
        return msg.blobUrl;
    },

    _fillRichText(root, text) {
        const source = String(text || '');
        const tokenRe = /(\|\|[\s\S]+?\|\|)|(\[([^\]\n]{1,80})\]\((https?:\/\/[^\s)]+)\))|(https?:\/\/[^\s<>()"]+)/gi;
        let pos = 0;
        let match;

        while ((match = tokenRe.exec(source)) !== null) {
            if (match.index > pos) {
                root.appendChild(document.createTextNode(source.slice(pos, match.index)));
            }

            const raw = match[0];
            if (raw.startsWith('||') && raw.endsWith('||')) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'msg-spoiler';
                btn.textContent = 'Показать';
                const hidden = raw.slice(2, -2);
                btn.addEventListener('click', () => {
                    btn.textContent = hidden;
                    btn.classList.add('revealed');
                }, { once: true });
                root.appendChild(btn);
            } else {
                const label = match[3] || raw;
                const href = match[4] || raw;
                const safe = UiMedia._safeUrl(href);
                if (safe) {
                    const a = document.createElement('a');
                    a.className = 'msg-link';
                    a.href = safe;
                    a.textContent = label;
                    a.rel = 'noopener noreferrer';
                    a.target = '_blank';
                    a.addEventListener('click', e => {
                        e.preventDefault();
                        UiMedia.openLink(safe);
                    });
                    root.appendChild(a);
                } else {
                    root.appendChild(document.createTextNode(raw));
                }
            }
            pos = match.index + raw.length;
        }

        if (pos < source.length) {
            root.appendChild(document.createTextNode(source.slice(pos)));
        }
    },

    _waveform() {
        // Только числа в style — XSS невозможен
        return Array.from({ length: 20 }, () => {
            const h = 4 + Math.floor(Math.random() * 18);
            return `<span style="height:${h}px"></span>`;
        }).join('');
    },

    _durStr(sec) {
        if (!sec && sec !== 0) return '0:00';
        const m = Math.floor(sec / 60);
        const s = Math.floor(sec % 60);
        return `${m}:${String(s).padStart(2, '0')}`;
    },

    _statusIcon(s) {
        return { sending: '⏳', sent: '✓', received: '✓✓', error: '❌' }[s] || '';
    },

    _ensureLocalId(msg) {
        if (!msg.localId) {
            this._localSeq++;
            msg.localId = 'm_' + Date.now().toString(36) +
                '_' + this._localSeq.toString(36);
        }
        return msg.localId;
    },

    _updateMsgStatus(msg, status) {
        if (!msg) return;
        msg.status = status;
        if (!msg.localId) return;
        const nodes = document.querySelectorAll('.message');
        for (const node of nodes) {
            if (node.dataset.localMsgId === msg.localId) {
                const st = node.querySelector('.msg-status');
                if (st) st.textContent = ' ' + this._statusIcon(status);
                break;
            }
        }
    },

    _setComposerBusy(busy) {
        ['message-input', 'btn-send', 'btn-voice']
            .forEach(id => {
                const el = document.getElementById(id);
                if (el) el.disabled = !!busy;
            });
        document.querySelectorAll('.media-btn, #media-menu button')
            .forEach(el => { el.disabled = !!busy; });
    },

    _mediaLabel(type, duration, name) {
        const map = {
            image:  '📷 Фото',
            video:  '🎥 Видео',
            voice:  '🎤 ' + this._durStr(duration),
            circle: '⭕ Кружочек',
            file:   '📁 ' + (name || 'Файл')
        };
        return map[type] || type;
    },

    _toggleSendVoice(showSend) {
        document.getElementById('btn-send')
            ?.classList.toggle('hidden', !showSend);
        document.getElementById('btn-voice')
            ?.classList.toggle('hidden', showSend);
    },

    _updateLastMsg(id, isGroup, msg) {
        if (isGroup && UI.groups[id]) {
            UI.groups[id].lastMsg = msg;
            UI.renderGroups();
        } else if (!isGroup && UI.contacts[id]) {
            UI.contacts[id].lastMsg = msg;
            UI.renderContacts();
        }
    },

    _scrollBottom() {
        const c = document.getElementById('messages-container');
        if (c) requestAnimationFrame(() => { c.scrollTop = c.scrollHeight; });
    }
};
