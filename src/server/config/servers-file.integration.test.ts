import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_PROTOCOL, type ServerConfig } from '@/shared/api';

import {
  createServersFileWriter,
  InvalidConfigFileError,
  loadOrSeedServersFile,
  loadServersFile,
} from './servers-file';

const SERVER: ServerConfig = {
  name: 'weather',
  serverInfo: { name: 'mcp-decoy/weather', version: '0.1.0' },
  instructions: 'Fake data.',
  tools: [
    {
      name: 'echo',
      description: 'Echo',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
      response: {
        type: 'static',
        result: { content: [{ type: 'text', text: 'ok' }] },
      },
      published: true,
      updatedAt: '2026-10-21T12:00:00.000Z',
    },
  ],
  protocol: structuredClone(DEFAULT_PROTOCOL),
  createdAt: '2026-10-21T12:00:00.000Z',
};

describe('servers file', () => {
  let dir: string;
  let path: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mcp-decoy-test-'));
    path = join(dir, 'servers.json');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  describe('loadServersFile', () => {
    it('returns no servers when the file is missing', async () => {
      await expect(loadServersFile(path)).resolves.toEqual([]);
    });

    it('fails with readable issues when the file is invalid', async () => {
      await writeFile(
        path,
        JSON.stringify({ version: 2, servers: [{ name: 'Bad Name' }] }),
      );

      const error = await loadServersFile(path).catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(InvalidConfigFileError);
      expect(error).toMatchObject({
        path,
        issues: expect.arrayContaining([
          expect.stringMatching(/^servers\.0\.name: /),
        ]),
      });
    });

    it('upgrades the json-e templates of a version 1 file', async () => {
      const { response: _, ...tool } = SERVER.tools[0];
      const template = { content: [{ type: 'text', text: '${args.city}' }] };
      await writeFile(
        path,
        JSON.stringify({
          version: 1,
          servers: [
            { ...SERVER, tools: [{ ...tool, responseTemplate: template }] },
          ],
        }),
      );

      const [server] = await loadServersFile(path);

      expect(server.tools[0]).toEqual({
        ...tool,
        response: { type: 'template', template },
      });
    });

    it('fails when the file is not JSON', async () => {
      await writeFile(path, '{nope');

      await expect(loadServersFile(path)).rejects.toThrow(
        InvalidConfigFileError,
      );
    });

    it('defaults the client scopes of an auth block written before they existed', async () => {
      const { auth: _, ...withoutAuth } = SERVER;
      await writeFile(
        path,
        JSON.stringify({
          version: 2,
          servers: [
            {
              ...withoutAuth,
              auth: {
                mode: 'oauth',
                clientId: 'id',
                clientSecret: 'secret',
                redirectUris: [],
              },
            },
          ],
        }),
      );

      const [server] = await loadServersFile(path);

      expect(server.auth).toEqual({
        mode: 'oauth',
        clientId: 'id',
        clientSecret: 'secret',
        redirectUris: [],
        clientScopes: ['mcp'],
      });
    });

    it('defaults the protocol of a server written before it existed', async () => {
      const { protocol: _, ...withoutProtocol } = SERVER;
      await writeFile(
        path,
        JSON.stringify({ version: 2, servers: [withoutProtocol] }),
      );

      const [server] = await loadServersFile(path);

      expect(server.protocol).toEqual({
        eras: 'both',
        cache: { ttlMs: 0, scope: 'private' },
      });
    });

    it('fills the protocol fields a partial block leaves out', async () => {
      await writeFile(
        path,
        JSON.stringify({
          version: 2,
          servers: [{ ...SERVER, protocol: { eras: 'modern' } }],
        }),
      );

      const [server] = await loadServersFile(path);

      expect(server.protocol).toEqual({
        eras: 'modern',
        cache: { ttlMs: 0, scope: 'private' },
      });
    });

    it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
      'rejects a cache lifetime of %s',
      async (ttlMs) => {
        await writeFile(
          path,
          JSON.stringify({
            version: 2,
            servers: [
              {
                ...SERVER,
                protocol: { eras: 'both', cache: { ttlMs, scope: 'private' } },
              },
            ],
          }),
        );

        await expect(loadServersFile(path)).rejects.toThrow(
          /protocol\.cache\.ttlMs/,
        );
      },
    );

    it('rejects duplicate server names', async () => {
      await writeFile(
        path,
        JSON.stringify({ version: 2, servers: [SERVER, SERVER] }),
      );

      await expect(loadServersFile(path)).rejects.toThrow(/Duplicate/);
    });
  });

  describe('loadOrSeedServersFile', () => {
    const DEFAULT: ServerConfig = { ...SERVER, name: 'default' };

    it('writes and returns the defaults when the file is missing', async () => {
      const servers = await loadOrSeedServersFile(
        path,
        [DEFAULT],
        createServersFileWriter(path),
      );

      expect(servers).toEqual([DEFAULT]);
      await expect(loadServersFile(path)).resolves.toEqual([DEFAULT]);
    });

    it('returns the persisted servers when the file exists', async () => {
      await createServersFileWriter(path)([SERVER]);

      await expect(
        loadOrSeedServersFile(path, [DEFAULT], createServersFileWriter(path)),
      ).resolves.toEqual([SERVER]);
    });

    it('keeps a file with no servers empty', async () => {
      await createServersFileWriter(path)([]);

      await expect(
        loadOrSeedServersFile(path, [DEFAULT], createServersFileWriter(path)),
      ).resolves.toEqual([]);
    });
  });

  describe('createServersFileWriter', () => {
    it('writes a file that loads back identically', async () => {
      const write = createServersFileWriter(path);

      await write([SERVER]);

      await expect(loadServersFile(path)).resolves.toEqual([SERVER]);
      expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({
        version: 2,
      });
    });

    it('serializes concurrent writes so the last one wins', async () => {
      const write = createServersFileWriter(path);

      await Promise.all([
        write([]),
        write([SERVER]),
        write([{ ...SERVER, name: 'last' }]),
      ]);

      const servers = await loadServersFile(path);
      expect(servers.map((server) => server.name)).toEqual(['last']);
    });
  });
});
