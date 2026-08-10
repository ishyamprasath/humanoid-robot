export class RelayClient {
    constructor() {
        this.socket = null;
        this.handlers = new Map();
        this.reconnectTimer = null;
    }

    connect() {
        // Idempotent. On the combined /robot page BOTH main.js and
        // simulation.js call connect() on the same singleton; without this
        // guard the second call replaced this.socket and orphaned the first,
        // leaving two live sockets that shared one handler map — so every
        // broadcast from the server was handled twice.
        if (this.socket &&
            (this.socket.readyState === WebSocket.OPEN ||
             this.socket.readyState === WebSocket.CONNECTING)) {
            return;
        }

        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${window.location.host}/relay`;
        this.socket = new WebSocket(wsUrl);

        this.socket.onopen = () => {
            console.log('[Relay] Connected');
            if (this.handlers.has('open')) {
                this.handlers.get('open').forEach(cb => cb());
            }
            if (this.reconnectTimer) {
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = null;
            }
        };

        this.socket.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data.type) this.#dispatch(data.type, data.payload);
            } catch (e) {
                console.error('[Relay] Failed to parse message', e);
            }
        };

        this.socket.onclose = () => {
            console.log('[Relay] Disconnected. Reconnecting...');
            this.reconnectTimer = setTimeout(() => this.connect(), 2000);
        };
    }

    publish(type, payload) {
        if (this.socket && this.socket.readyState === WebSocket.OPEN) {
            this.socket.send(JSON.stringify({ type, payload }));
        }
        // Also deliver to handlers in THIS page. The server only fans a message
        // out to other clients, so without local loopback a page that hosts both
        // the brain and the simulator (see /robot) would never see its own
        // events — they'd go out to the network and never come back.
        //
        // Safe because every handler that could see its own publish is already
        // filtered: the motion/expression handlers act only on
        // `source === "sim"`, and the rest are published by one page and
        // consumed by a different one.
        this.#dispatch(type, payload);
    }

    #dispatch(type, payload) {
        const handlers = this.handlers.get(type);
        if (!handlers) return;
        for (const cb of handlers) {
            try { cb(payload); } catch (e) { console.error(`[Relay] handler for "${type}" threw`, e); }
        }
    }

    on(type, callback) {
        if (!this.handlers.has(type)) {
            this.handlers.set(type, []);
        }
        this.handlers.get(type).push(callback);
    }
}

export const relay = new RelayClient();
