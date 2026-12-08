import { type CallToolResult } from '@modelcontextprotocol/server';

import { type FieldError, type ToolResponse } from '@/shared/api';

import { checkCallToolResult } from './call-tool-result';
import {
  compileResponseFunction,
  describeFunctionError,
  type ResponseContext,
} from './function';
import { renderTemplate } from './template';

/** Response of new tools: a function that echoes the arguments back as JSON text. */
export const DEFAULT_RESPONSE: ToolResponse = {
  type: 'function',
  source: [
    'async ({ args, signal }) => {',
    '  // Uncomment to answer like a slow server:',
    '  // await new Promise((resolve) => setTimeout(resolve, 2000));',
    '  return {',
    "    content: [{ type: 'text', text: JSON.stringify(args) }],",
    '  };',
    '}',
  ].join('\n'),
};

/**
 * Produces the result of a `tools/call` from a tool's response.
 *
 * A failure of the response itself becomes a tool error (`isError: true`)
 * whose text starts with `MCP Decoy:`: a template that fails to render, a
 * function that doesn't compile or throws, or anything that isn't a valid
 * `CallToolResult`. That way it never passes for a client bug.
 *
 * @param response - The tool's response.
 * @param context - The call's arguments and abort signal.
 * @throws Whatever the function throws with a numeric `code`, such as
 * `Object.assign(new Error('Rate limited'), { code: -32000 })`: the SDK
 * answers it as a JSON-RPC error with that code, message and `data`.
 */
export async function respond(
  response: ToolResponse,
  context: ResponseContext,
): Promise<CallToolResult> {
  const produced = await produce(response, context);
  if (!produced.ok) {
    return produced.failure;
  }
  const checked = checkCallToolResult(produced.output);
  return checked.ok
    ? checked.result
    : failure(
        `the ${response.type} response of this tool is not a valid CallToolResult.`,
        checked.errors,
      );
}

/**
 * Finds the problems of a response that show before any call: a static result
 * that isn't a valid `CallToolResult`, a function that doesn't compile. A
 * template's problems mostly depend on the arguments, so they show on calls.
 *
 * Checking a function evaluates its source, which defines the function but
 * doesn't call it.
 *
 * @param response - The response to check.
 * @returns One entry per problem, with paths from the tool (`response.…`).
 */
export function checkResponse(response: ToolResponse): FieldError[] {
  switch (response.type) {
    case 'static': {
      const checked = checkCallToolResult(response.result);
      return checked.ok
        ? []
        : checked.errors.map(({ path, message }) => ({
            path: path === '' ? 'response.result' : `response.result.${path}`,
            message,
          }));
    }
    case 'function': {
      try {
        compileResponseFunction(response.source);
        return [];
      } catch (error) {
        return [
          { path: 'response.source', message: describeFunctionError(error) },
        ];
      }
    }
    case 'template':
      return [];
  }
}

type Produced =
  | {
      /** The response produced something, not checked yet. */
      ok: true;
      /** What it produced. */
      output: unknown;
    }
  | {
      /** The response failed. */
      ok: false;
      /** The tool error that reports why. */
      failure: CallToolResult;
    };

const produce = async (
  response: ToolResponse,
  context: ResponseContext,
): Promise<Produced> => {
  switch (response.type) {
    case 'static':
      return { ok: true, output: response.result };
    case 'template': {
      const rendered = renderTemplate(response.template, {
        args: context.args,
      });
      return rendered.ok
        ? { ok: true, output: rendered.output }
        : {
            ok: false,
            failure: failure(
              'the response template of this tool failed to render.',
              rendered.errors,
            ),
          };
    }
    case 'function':
      return call(response.source, context);
  }
};

const call = async (
  source: string,
  context: ResponseContext,
): Promise<Produced> => {
  let run;
  try {
    run = compileResponseFunction(source);
  } catch (error) {
    return {
      ok: false,
      failure: failure(
        'the response function of this tool failed to compile.',
        [{ path: '', message: describeFunctionError(error) }],
      ),
    };
  }
  try {
    const output: unknown = await run(context);
    return { ok: true, output };
  } catch (error) {
    if (hasProtocolCode(error)) {
      throw error;
    }
    return {
      ok: false,
      failure: failure('the response function of this tool threw an error.', [
        { path: '', message: describeFunctionError(error) },
      ]),
    };
  }
};

/** A thrown value the SDK turns into a JSON-RPC error with this code. */
const hasProtocolCode = (error: unknown): error is { code: number } =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  Number.isSafeInteger(error.code);

const failure = (summary: string, errors: FieldError[]): CallToolResult => ({
  content: [
    {
      type: 'text',
      text: [
        `MCP Decoy: ${summary}`,
        ...errors.map(({ path, message }) =>
          path === '' ? message : `${path}: ${message}`,
        ),
      ].join('\n'),
    },
  ],
  isError: true,
});
