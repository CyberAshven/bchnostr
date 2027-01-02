import React, { useEffect, useRef, useState } from 'react';
import { Bluetooth, Loader2, Radio, Send, Unplug } from 'lucide-react';
import {
  connectNipBleDevice,
  encodeNipBleMessage,
  getWebBluetooth,
  NipBleChannel,
  type NipBleLink,
} from '../lib/nipBE';

function makeLoopbackLink(): { link: NipBleLink; peer: NipBleChannel } {
  let handler: ((data: Uint8Array) => void) | null = null;
  let peerHandler: ((data: Uint8Array) => void) | null = null;
  const peer = new NipBleChannel({
    async write(bytes) {
      handler?.(bytes);
    },
    onData(cb) {
      peerHandler = cb;
    },
    async close() { /* closed */ },
  }, 60);
  const link: NipBleLink = {
    async write(bytes) {
      peerHandler?.(bytes);
    },
    onData(cb) {
      handler = cb;
    },
    async close() {
      await peer.close();
    },
  };
  return { link, peer };
}

export default function BlePage() {
  const [supported] = useState(() => Boolean(getWebBluetooth()));
  const [channel, setChannel] = useState<NipBleChannel | null>(null);
  const [status, setStatus] = useState<string>('Not connected');
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<string[]>([]);
  const [payload, setPayload] = useState('["REQ","ble",{"kinds":[1],"limit":20}]');
  const [busy, setBusy] = useState(false);
  const [localTest, setLocalTest] = useState(false);
  const channelRef = useRef<NipBleChannel | null>(null);

  useEffect(() => () => {
    void channelRef.current?.close();
  }, []);

  const wireChannel = (next: NipBleChannel) => {
    channelRef.current = next;
    setChannel(next);
    next.setHandlers({
      onMessage: (message) => {
        setMessages((prev) => [...prev.slice(-49), JSON.stringify(message)]);
      },
      onError: (err) => setError(err.message),
      onDisconnect: () => {
        if (channelRef.current === next) {
          channelRef.current = null;
          setChannel(null);
          setStatus('Disconnected');
        }
      },
    });
  };

  const connect = async () => {
    setError(null);
    setBusy(true);
    try {
      setStatus('Requesting Bluetooth device...');
      const { channel: next } = await connectNipBleDevice();
      wireChannel(next);
      setStatus('Connected over Web Bluetooth (GATT client)');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bluetooth connection failed');
      setStatus('Not connected');
    } finally {
      setBusy(false);
    }
  };

  const connectLocalTest = () => {
    setError(null);
    setMessages([]);
    const { link, peer } = makeLoopbackLink();
    peer.setHandlers({
      onMessage: (message) => {
        const parsed = Array.isArray(message) ? message : null;
        if (parsed?.[0] === 'REQ') {
          void peer.send(['EOSE', parsed[1] || 'ble']);
        }
      },
    });
    const local = new NipBleChannel(link, 60);
    wireChannel(local);
    setLocalTest(true);
    setStatus('Local loopback test connected');
  };

  const disconnect = async () => {
    const current = channelRef.current;
    channelRef.current = null;
    setChannel(null);
    setLocalTest(false);
    if (current) await current.close().catch(() => undefined);
    setStatus('Not connected');
  };

  const send = async () => {
    const current = channelRef.current;
    if (!current) return;
    setError(null);
    try {
      const message: unknown = JSON.parse(payload);
      setMessages((prev) => [...prev.slice(-49), `> ${JSON.stringify(message)}`]);
      await current.send(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send BLE message');
    }
  };

  const previewChunks = async () => {
    setError(null);
    try {
      const chunks = await encodeNipBleMessage(JSON.parse(payload), 60);
      setMessages((prev) => [...prev.slice(-49), `Encoded ${chunks.length} batch(es): ${chunks.map((c) => c.length).join(', ')} bytes`]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not encode BLE message');
    }
  };

  return (
    <div>
      <div className="sticky top-0 z-10 border-b border-border bg-background/80 px-4 py-3 backdrop-blur-md">
        <h1 className="flex items-center gap-2 text-lg font-bold">
          <Bluetooth className="h-5 w-5 text-primary" /> BLE Share
        </h1>
        <p className="mt-0.5 text-[11px] text-muted-foreground">NIP-BE Nostr BLE Communications Protocol (draft, unrecommended)</p>
      </div>

      <div className="mx-auto max-w-3xl space-y-4 p-4">
        <section className="rounded-2xl border border-border bg-card p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${
              channel ? 'bg-emerald-500/10 text-emerald-600' : 'bg-muted text-muted-foreground'
            }`}>
              <Radio className="h-3 w-3" /> {status}
            </span>
            {supported ? (
              <button
                type="button"
                onClick={() => void connect()}
                disabled={busy || Boolean(channel)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Bluetooth className="h-3.5 w-3.5" />}
                Connect BLE device
              </button>
            ) : (
              <span className="text-[11px] text-amber-600">Web Bluetooth is not available in this browser</span>
            )}
            <button
              type="button"
              onClick={connectLocalTest}
              disabled={Boolean(channel)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50"
            >
              Local loopback test
            </button>
            {channel && (
              <button
                type="button"
                onClick={() => void disconnect()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <Unplug className="h-3.5 w-3.5" /> Disconnect
              </button>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">
            The browser acts as the GATT client. It connects to the NIP-BE service UUID
            {' '}<code className="font-mono">0000180f-0000-1000-8000-00805f9b34fb</code>,
            writes DEFLATE-compressed NIP-01 messages in indexed batches, and reads notifications from the peer.
            A browser cannot advertise a GATT server, so relay-role advertising requires a native peer.
          </p>
          {error && <p className="rounded-lg bg-red-500/10 p-2 text-xs text-red-500">{error}</p>}
        </section>

        <section className="rounded-2xl border border-border bg-card p-4 space-y-2">
          <label className="block text-xs font-semibold">NIP-01 message (JSON)</label>
          <textarea
            value={payload}
            onChange={(e) => setPayload(e.target.value)}
            rows={4}
            className="w-full rounded-lg bg-muted px-3 py-2 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-primary"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void send()}
              disabled={!channel}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" /> Send
            </button>
            <button
              type="button"
              onClick={() => void previewChunks()}
              className="rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted"
            >
              Preview batches
            </button>
            {localTest && <span className="self-center text-[10px] text-muted-foreground">Loopback peer replies EOSE to REQ</span>}
          </div>
        </section>

        <section className="rounded-2xl border border-border bg-card p-4">
          <h2 className="mb-2 text-xs font-semibold">Received messages</h2>
          {messages.length === 0 ? (
            <p className="text-xs text-muted-foreground">No BLE messages yet.</p>
          ) : (
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted/50 p-2 font-mono text-[11px]">
              {messages.join('\n')}
            </pre>
          )}
        </section>
      </div>
    </div>
  );
}
