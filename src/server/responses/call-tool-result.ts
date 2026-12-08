import {
  type CallToolResult,
  specTypeSchemas,
} from '@modelcontextprotocol/server';

import { type FieldError } from '@/shared/api';

/** Outcome of `checkCallToolResult`. */
export type CallToolResultCheck =
  | {
      /** The value is a valid `CallToolResult`. */
      ok: true;
      /** The value, typed. */
      result: CallToolResult;
    }
  | {
      /** The value is not a valid `CallToolResult`. */
      ok: false;
      /** One entry per problem; paths are relative to the value. */
      errors: FieldError[];
    };

/**
 * Checks that a value is a valid MCP `CallToolResult`.
 *
 * @param value - What a static response holds, or what a template or a
 * function produced.
 */
export function checkCallToolResult(value: unknown): CallToolResultCheck {
  const validation =
    specTypeSchemas.CallToolResult['~standard'].validate(value);
  if (validation.issues === undefined) {
    return { ok: true, result: validation.value };
  }
  return {
    ok: false,
    errors: validation.issues.map((issue) => ({
      path: formatPath(issue.path ?? []),
      message: `Not a valid CallToolResult: ${issue.message}`,
    })),
  };
}

const formatPath = (
  path: ReadonlyArray<PropertyKey | { key: PropertyKey }>,
): string =>
  path
    .map((segment) =>
      typeof segment === 'object' ? String(segment.key) : String(segment),
    )
    .join('.');
