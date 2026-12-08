import { readFile } from 'node:fs/promises';

import { z } from 'zod';

import { type ServerConfig, serverConfigSchema } from '@/shared/api';

import { writeFileAtomic } from './atomic-write';

/** Contents of `servers.json`. */
export type ServersFile = {
  /** File format version. */
  version: 2;
  /** Every persisted server. */
  servers: ServerConfig[];
};

const serversFileSchema: z.ZodType<ServersFile> = z
  .strictObject({
    version: z.literal(2).describe('File format version.'),
    servers: z.array(serverConfigSchema).describe('Every persisted server.'),
  })
  .superRefine((file, ctx) => {
    const seen = new Set<string>();
    file.servers.forEach((server, index) => {
      if (seen.has(server.name)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate server name "${server.name}"`,
          path: ['servers', index, 'name'],
        });
      }
      seen.add(server.name);
    });
  });

/**
 * Version 1 kept a tool's json-e template in `responseTemplate`. Version 2
 * keeps `response`, of which a json-e template is one type.
 */
const versionOneFileSchema = z
  .looseObject({
    version: z.literal(1),
    servers: z.array(
      z.looseObject({
        tools: z
          .array(z.looseObject({ responseTemplate: z.json().optional() }))
          .optional(),
      }),
    ),
  })
  .transform(({ servers, ...file }) => ({
    ...file,
    version: 2,
    servers: servers.map(({ tools, ...server }) => ({
      ...server,
      ...(tools === undefined ? {} : { tools: tools.map(upgradeTool) }),
    })),
  }));

const upgradeTool = ({ responseTemplate, ...tool }: Record<string, unknown>) =>
  responseTemplate === undefined
    ? tool
    : { ...tool, response: { type: 'template', template: responseTemplate } };

/**
 * Upgrades a version 1 file to version 2. Anything else is returned as is,
 * for the version 2 schema to accept or reject.
 */
const upgrade = (json: unknown): unknown => {
  const versionOne = versionOneFileSchema.safeParse(json);
  return versionOne.success ? versionOne.data : json;
};

/** `servers.json` exists but can't be used. Carries readable issues. */
export class InvalidConfigFileError extends Error {
  override name = 'InvalidConfigFileError';

  /** Absolute path of the offending file. */
  readonly path: string;
  /** One line per problem, e.g. `servers.0.name: Invalid string`. */
  readonly issues: string[];

  /**
   * @param path - Absolute path of the offending file.
   * @param issues - One line per problem.
   */
  constructor(path: string, issues: string[]) {
    super(`Invalid config file ${path}:\n${issues.join('\n')}`);
    this.path = path;
    this.issues = issues;
  }
}

/** Reads `servers.json`; `undefined` when the file is missing. */
async function readServersFile(
  path: string,
): Promise<ServerConfig[] | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (isMissingFileError(error)) {
      return undefined;
    }
    throw error;
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new InvalidConfigFileError(path, [
      `Not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }

  const result = serversFileSchema.safeParse(upgrade(json));
  if (!result.success) {
    throw new InvalidConfigFileError(
      path,
      result.error.issues.map(
        (issue) =>
          `${issue.path.length === 0 ? '(root)' : issue.path.join('.')}: ${issue.message}`,
      ),
    );
  }
  return result.data.servers;
}

/**
 * Loads the servers persisted in `path`. A missing file means no servers.
 *
 * @param path - Absolute path of `servers.json`.
 * @throws {InvalidConfigFileError} When the file is not valid JSON or doesn't match the schema.
 */
export async function loadServersFile(path: string): Promise<ServerConfig[]> {
  return (await readServersFile(path)) ?? [];
}

/**
 * Loads the servers persisted in `path`. When the file is missing, writes
 * `defaults` to it and returns them. An existing file is never overridden, even
 * one with no servers.
 *
 * @param path - Absolute path of `servers.json`.
 * @param defaults - Servers a fresh configuration starts with.
 * @param write - Persists servers to `path`.
 * @throws {InvalidConfigFileError} When the file is not valid JSON or doesn't match the schema.
 */
export async function loadOrSeedServersFile(
  path: string,
  defaults: ServerConfig[],
  write: ServersFileWriter,
): Promise<ServerConfig[]> {
  const existing = await readServersFile(path);
  if (existing !== undefined) {
    return existing;
  }
  await write(defaults);
  return defaults;
}

/** Persists servers to `servers.json`. */
export type ServersFileWriter = (servers: ServerConfig[]) => Promise<void>;

/**
 * Creates a writer that persists servers to `path` atomically. Writes are
 * serialized through one queue, so concurrent calls can't interleave; each
 * call resolves once its own snapshot is on disk.
 *
 * @param path - Absolute path of `servers.json`.
 */
export function createServersFileWriter(path: string): ServersFileWriter {
  let queue: Promise<void> = Promise.resolve();

  return (servers) => {
    const contents = `${JSON.stringify(
      serversFileSchema.parse({ version: 2, servers }),
      null,
      2,
    )}\n`;
    const write = queue.then(async () => writeFileAtomic(path, contents));
    queue = write.catch(() => {});
    return write;
  };
}

type ErrnoError = Error & { code: string };

const isErrnoError = (error: unknown): error is ErrnoError =>
  error instanceof Error && 'code' in error && typeof error.code === 'string';

const isMissingFileError = (error: unknown): boolean =>
  isErrnoError(error) && error.code === 'ENOENT';
