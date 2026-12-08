import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { ConflictError, NotFoundError, ValidationError } from '@/server/errors';
import { type MCPDecoyEvents, type EventBus } from '@/server/events';
import { createServerRepository } from '@/server/servers';
import {
  DEFAULT_PROTOCOL,
  type ServerConfig,
  type ToolResponse,
} from '@/shared/api';

import { createToolsService, type ToolsService } from './service';

const NOW = new Date('2026-10-21T12:00:00.000Z');

const server = (): ServerConfig => ({
  name: 'weather',
  serverInfo: { name: 'mcp-decoy/weather', version: '0.1.0' },
  tools: [],
  protocol: structuredClone(DEFAULT_PROTOCOL),
  createdAt: NOW.toISOString(),
});

describe('ToolsService', () => {
  let mockPersist: ReturnType<
    typeof vi.fn<(servers: ServerConfig[]) => Promise<void>>
  >;
  let mockEvents: {
    emit: Mock<EventBus<MCPDecoyEvents>['emit']>;
    on: Mock<EventBus<MCPDecoyEvents>['on']>;
  };
  let service: ToolsService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPersist = vi.fn(async () => {});
    mockEvents = {
      emit: vi.fn<EventBus<MCPDecoyEvents>['emit']>(),
      on: vi.fn<EventBus<MCPDecoyEvents>['on']>(),
    };
    service = createToolsService({
      repository: createServerRepository({
        initial: [server()],
        persist: mockPersist,
      }),
      events: mockEvents,
      now: () => NOW,
    });
  });

  describe('create', () => {
    it('creates a draft with defaults without notifying clients', async () => {
      const tool = await service.create('weather', { name: 'echo' });

      expect(tool).toEqual({
        name: 'echo',
        description: '',
        inputSchema: { type: 'object', properties: {} },
        annotations: {},
        response: {
          type: 'function',
          source: expect.stringContaining('JSON.stringify(args)'),
        },
        published: false,
        updatedAt: NOW.toISOString(),
      });
      expect(mockPersist).toHaveBeenCalledTimes(1);
      expect(mockEvents.emit).not.toHaveBeenCalled();
    });

    it('notifies clients when created published', async () => {
      await service.create('weather', { name: 'echo', published: true });

      expect(mockEvents.emit).toHaveBeenCalledExactlyOnceWith('toolsChanged', {
        server: 'weather',
      });
    });

    it('throws ConflictError for a duplicate name', async () => {
      await service.create('weather', { name: 'echo' });

      await expect(service.create('weather', { name: 'echo' })).rejects.toThrow(
        ConflictError,
      );
    });

    it('throws NotFoundError for an unknown server', async () => {
      await expect(service.create('nope', { name: 'echo' })).rejects.toThrow(
        NotFoundError,
      );
    });

    it('throws ValidationError for a static result that is not a CallToolResult', async () => {
      const error = await service
        .create('weather', {
          name: 'echo',
          response: { type: 'static', result: { content: 'nope' } },
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({
        errors: [
          {
            path: 'response.result.content',
            message: expect.stringContaining('Not a valid CallToolResult'),
          },
        ],
      });
      expect(mockPersist).not.toHaveBeenCalled();
    });

    it('throws ValidationError for a function that does not compile', async () => {
      const error = await service
        .create('weather', {
          name: 'echo',
          response: {
            type: 'function',
            source: '({ args }) => {\n  return (\n}',
          },
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({
        errors: [
          {
            path: 'response.source',
            message: expect.stringMatching(/^SyntaxError \(line 3\): /),
          },
        ],
      });
    });

    it('throws ValidationError for a source that is not a function', async () => {
      await expect(
        service.create('weather', {
          name: 'echo',
          response: { type: 'function', source: '42' },
        }),
      ).rejects.toThrow(/must be a function expression/);
    });
  });

  describe('update', () => {
    it('replaces the response', async () => {
      await service.create('weather', { name: 'echo' });
      const response: ToolResponse = {
        type: 'static',
        result: { content: [{ type: 'text', text: 'ok' }] },
      };

      const tool = await service.update('weather', 'echo', { response });

      expect(tool.response).toEqual(response);
    });

    it('throws ValidationError for an invalid response and keeps the tool', async () => {
      const created = await service.create('weather', { name: 'echo' });

      await expect(
        service.update('weather', 'echo', {
          response: { type: 'function', source: 'nope(' },
        }),
      ).rejects.toThrow(ValidationError);
      expect(service.get('weather', 'echo')).toEqual(created);
    });

    it('publishes a draft and notifies clients', async () => {
      await service.create('weather', { name: 'echo' });

      const tool = await service.update('weather', 'echo', { published: true });

      expect(tool.published).toBe(true);
      expect(service.listPublished('weather').map((t) => t.name)).toEqual([
        'echo',
      ]);
      expect(mockEvents.emit).toHaveBeenCalledExactlyOnceWith('toolsChanged', {
        server: 'weather',
      });
    });

    it('notifies clients when unpublishing', async () => {
      await service.create('weather', { name: 'echo', published: true });
      mockEvents.emit.mockClear();

      await service.update('weather', 'echo', { published: false });

      expect(mockEvents.emit).toHaveBeenCalledExactlyOnceWith('toolsChanged', {
        server: 'weather',
      });
    });

    it('does not notify clients when editing a draft', async () => {
      await service.create('weather', { name: 'echo' });

      await service.update('weather', 'echo', { description: 'Echo' });

      expect(mockEvents.emit).not.toHaveBeenCalled();
    });

    it('renames a tool and removes the title with null', async () => {
      await service.create('weather', { name: 'echo', title: 'Echo' });

      const tool = await service.update('weather', 'echo', {
        name: 'echo2',
        title: null,
      });

      expect(tool.name).toBe('echo2');
      expect(tool).not.toHaveProperty('title');
      expect(() => service.get('weather', 'echo')).toThrow(NotFoundError);
    });

    it('throws ConflictError when renaming onto another tool', async () => {
      await service.create('weather', { name: 'a' });
      await service.create('weather', { name: 'b' });

      await expect(
        service.update('weather', 'a', { name: 'b' }),
      ).rejects.toThrow(ConflictError);
    });
  });

  describe('delete', () => {
    it('removes a published tool and notifies clients', async () => {
      await service.create('weather', { name: 'echo', published: true });
      mockEvents.emit.mockClear();

      await service.delete('weather', 'echo');

      expect(service.list('weather')).toEqual([]);
      expect(mockEvents.emit).toHaveBeenCalledExactlyOnceWith('toolsChanged', {
        server: 'weather',
      });
    });

    it('throws NotFoundError for an unknown tool', async () => {
      await expect(service.delete('weather', 'nope')).rejects.toThrow(
        NotFoundError,
      );
    });
  });

  describe('listPublished', () => {
    it('returns an empty list for an unknown server', () => {
      expect(service.listPublished('nope')).toEqual([]);
    });
  });
});
