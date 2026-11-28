import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ValkeyCommandClient, ValkeySubscriberClient } from './valkey-resp-client';

function parseCommand(buffer: Buffer): { parts: string[]; consumed: number } | null {
  const lineEnd = buffer.indexOf('\r\n');
  if (lineEnd < 0 || buffer[0] !== 42) return null;
  const count = Number(buffer.toString('utf8', 1, lineEnd));
  if (!Number.isInteger(count) || count < 0) return null;

  let cursor = lineEnd + 2;
  const parts: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const lengthEnd = buffer.indexOf('\r\n', cursor);
    if (lengthEnd < 0 || buffer[cursor] !== 36) return null;
    const length = Number(buffer.toString('utf8', cursor + 1, lengthEnd));
    if (!Number.isInteger(length) || length < 0) return null;
    const start = lengthEnd + 2;
    const end = start + length;
    if (buffer.length < end + 2) return null;
    parts.push(buffer.toString('utf8', start, end));
    cursor = end + 2;
  }
  return { parts, consumed: cursor };
}

describe('Valkey RESP client', () => {
  let server: net.Server | undefined;
  let client: ValkeyCommandClient | undefined;

  afterEach(async () => {
    await client?.close();
    await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
  });

  it('authenticates and selects the requested database before sending the caller command', async () => {
    const received: string[][] = [];
    server = net.createServer((socket) => {
      let pending = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        pending = Buffer.concat([pending, chunk]);
        let command = parseCommand(pending);
        while (command) {
          pending = pending.subarray(command.consumed);
          received.push(command.parts);
          if (command.parts[0] === 'PING') socket.write('+PONG\r\n');
          else socket.write('+OK\r\n');
          command = parseCommand(pending);
        }
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP test address');

    client = new ValkeyCommandClient({
      url: `redis://:test-password@127.0.0.1:${address.port}/2`,
      tlsEnabled: false,
      commandTimeoutMs: 250,
    });

    await expect(client.command(['PING'])).resolves.toBe('PONG');
    expect(received).toEqual([
      ['AUTH', 'test-password'],
      ['SELECT', '2'],
      ['PING'],
    ]);
  });

  it('never assigns a timed-out command reply to another caller', async () => {
    const sockets = new Set<net.Socket>();
    server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('data', () => { /* Deliberately withhold every response. */ });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address() as net.AddressInfo;
    client = new ValkeyCommandClient({ url: `redis://127.0.0.1:${address.port}`, commandTimeoutMs: 60 });
    const first = client.command(['GET', 'a']);
    const firstResult = first.catch((error: Error) => error.message);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const second = client.command(['GET', 'b']);
    const secondResult = second.catch((error: Error) => error.message);
    await firstResult;
    // A delayed response for A on the old stream must never satisfy B.
    for (const socket of sockets) socket.write('$1\r\na\r\n');
    expect(await secondResult).toMatch(/timed out/);
  });

  it('serializes concurrent callers behind AUTH and SELECT', async () => {
    const received: string[] = [];
    server = net.createServer((socket) => {
      let buffer = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        let command = parseCommand(buffer);
        while (command) {
          buffer = buffer.subarray(command.consumed);
          received.push(command.parts[0]);
          const response = command.parts[0] === 'PING' ? '+PONG\r\n' : '+OK\r\n';
          setTimeout(() => socket.write(response), 15);
          command = parseCommand(buffer);
        }
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address() as net.AddressInfo;
    client = new ValkeyCommandClient({ url: `redis://:test@127.0.0.1:${address.port}/2`, commandTimeoutMs: 250 });
    const first = client.command(['PING']);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = client.command(['PING']);
    await expect(Promise.all([first, second])).resolves.toEqual(['PONG', 'PONG']);
    expect(received).toEqual(['AUTH', 'SELECT', 'PING', 'PING']);
  });

  it('bounds a black-holed TLS handshake for publisher and subscriber (TD-49)', async () => {
    const sockets = new Set<net.Socket>();
    server = net.createServer(socket => {
      sockets.add(socket);
      socket.on('data', () => undefined);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address() as net.AddressInfo;
    const options = { url: `rediss://127.0.0.1:${address.port}`, commandTimeoutMs: 40, tlsServerName: 'localhost' };
    client = new ValkeyCommandClient(options);
    const subscriber = new ValkeySubscriberClient({ ...options, reconnectMinMs: 100, reconnectMaxMs: 200 });
    try {
      await expect(client.command(['PING'])).rejects.toThrow('connection timed out');
      await expect(subscriber.subscribe(['test'], () => undefined)).rejects.toThrow('connection timed out');
    } finally {
      await subscriber.close();
      for (const socket of sockets) socket.destroy();
    }
  });

  it('rejects callers on remote close and reconnects cleanly', async () => {
    let connections = 0;
    server = net.createServer(socket => {
      const connection = ++connections;
      socket.on('data', () => {
        if (connection === 1) socket.destroy();
        else socket.write('+PONG\r\n');
      });
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address() as net.AddressInfo;
    client = new ValkeyCommandClient({ url: `redis://127.0.0.1:${address.port}`, commandTimeoutMs: 200 });
    await expect(client.command(['PING'])).rejects.toThrow('socket closed');
    await expect(client.command(['PING'])).resolves.toBe('PONG');
    expect(connections).toBe(2);
  });
});
