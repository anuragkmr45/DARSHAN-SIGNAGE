import Fastify, { type FastifyInstance } from 'fastify';
import { io as connect, type Socket } from 'socket.io-client';
import { Server as SocketIOServer } from 'socket.io';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config', () => ({
  config: {
    NODE_ENV: 'test',
    APP_PUBLIC_BASE_URL: 'http://localhost:8080',
    CORS_ORIGINS: '',
    SOCKET_ALLOWED_ORIGINS: '',
    REALTIME_SOCKET_TRANSPORT: 'websocket',
    REALTIME_SOCKET_ALLOW_POLLING: true,
    REALTIME_WS_PATH: '/socket.io/',
    REALTIME_WS_PING_INTERVAL_MS: 25_000,
    REALTIME_WS_IDLE_TIMEOUT_MS: 20_000,
    WS_NOTIFICATION_MAX_BYTES: 4096,
  },
}));
vi.mock('@/observability/metrics', () => ({
  recordRealtimeSocketConnect: vi.fn(),
  recordRealtimeSocketDisconnect: vi.fn(),
  setWebsocketConnections: vi.fn(),
}));

import { getOrCreateSocketServer, getSocketServer } from './socket-server';

const apps: FastifyInstance[] = [];
const clients: Socket[] = [];
const transports: SocketIOServer[] = [];

async function openClient(app: FastifyInstance): Promise<Socket> {
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const client = connect(address, { transports: ['polling', 'websocket'], reconnection: false });
  clients.push(client);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Test socket did not upgrade')), 2000);
    const ready = () => {
      if (!client.connected || client.io.engine.transport.name !== 'websocket') return;
      clearTimeout(timer);
      resolve();
    };
    client.on('connect', ready);
    client.on('connect_error', reject);
    client.io.engine.on('upgrade', ready);
  });
  expect(client.io.engine.transport.name).toBe('websocket');
  return client;
}

function createApp(): FastifyInstance {
  const app = Fastify({ logger: false });
  apps.push(app);
  return app;
}

function ownTransport(io: SocketIOServer): SocketIOServer {
  transports.push(io);
  return io;
}

async function bounded<T>(promise: Promise<T>, ms = 1000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Fastify close stalled on an upgraded socket')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  for (const io of transports.splice(0)) await io.close();
  for (const app of apps.splice(0)) await app.close().catch(() => undefined);
  vi.restoreAllMocks();
});

describe('owned Socket.IO shutdown', () => {
  it('drains a real upgraded connection before Fastify waits for HTTP close', async () => {
    const app = createApp();
    ownTransport(getOrCreateSocketServer(app));
    const client = await openClient(app);
    expect(client.connected).toBe(true);

    await bounded(app.close());

    expect(app.server.listening).toBe(false);
    expect(getSocketServer()).toBeNull();
  });

  it('closes once when root and encapsulated consumers reuse the same HTTP server', async () => {
    const app = createApp();
    let transport: SocketIOServer | undefined;
    await app.register(async (plugin) => {
      transport = ownTransport(getOrCreateSocketServer(plugin));
      expect(getOrCreateSocketServer(plugin)).toBe(transport);
    });
    const close = vi.spyOn(transport!, 'close');
    expect(getOrCreateSocketServer(app)).toBe(transport);
    await openClient(app);

    await bounded(app.close());

    expect(close).toHaveBeenCalledTimes(1);
    expect((app as any).io).toBeUndefined();
  });

  it('registers lifecycle ownership for an already supplied Fastify transport', async () => {
    const app = createApp();
    const transport = ownTransport(new SocketIOServer(app.server));
    (app as any).io = transport;
    expect(getOrCreateSocketServer(app)).toBe(transport);
    const close = vi.spyOn(transport, 'close');
    await openClient(app);

    await bounded(app.close());

    expect(close).toHaveBeenCalledTimes(1);
    expect((app as any).io).toBeUndefined();
  });

  it('never closes another Fastify app through the process-wide lookup', async () => {
    const first = createApp();
    const second = createApp();
    const firstTransport = ownTransport(getOrCreateSocketServer(first));
    const secondTransport = ownTransport(getOrCreateSocketServer(second));
    await openClient(first);
    const secondClient = await openClient(second);
    const secondClose = vi.spyOn(secondTransport, 'close');

    await bounded(first.close());

    expect(firstTransport.engine.clientsCount).toBe(0);
    expect(secondClose).not.toHaveBeenCalled();
    expect(secondClient.connected).toBe(true);
    expect(getSocketServer()).toBe(secondTransport);
    await bounded(second.close());
    expect(getSocketServer()).toBeNull();
  });

  it('retains a transport close rejection instead of reporting successful Fastify shutdown', async () => {
    const app = createApp();
    const transport = ownTransport(getOrCreateSocketServer(app));
    await openClient(app);
    const closeTransport = transport.close.bind(transport);
    const failure = new Error('Owned transport close failed');
    vi.spyOn(transport, 'close').mockImplementationOnce(async () => {
      await closeTransport();
      throw failure;
    });

    await expect(bounded(app.close())).rejects.toBe(failure);
  });
});
