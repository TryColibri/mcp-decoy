import { Script } from 'node:vm';

/** What a response function receives on every `tools/call`. */
export type ResponseContext = {
  /** The `arguments` of the `tools/call` request. */
  args: Record<string, unknown>;
  /** Aborted when the client cancels the request or the connection closes. */
  signal: AbortSignal;
};

/** A compiled response function. It returns a `CallToolResult`, or a promise of one. */
export type ResponseFunction = (context: ResponseContext) => unknown;

/** File name of response functions in stack traces and syntax errors. */
export const RESPONSE_FUNCTION_FILENAME = 'response-function.js';

/**
 * Compiles the source of a response function: a JavaScript function
 * expression, such as `async ({ args }) => ({ content: [] })`. One trailing
 * semicolon is allowed, since formatters add it.
 *
 * The source runs in Decoy's own process, with its globals (`setTimeout`,
 * `fetch`, `process`, …) and no sandbox: it is the user's own code, defined
 * from the UI listener, which only accepts local requests.
 *
 * @param source - The function expression.
 * @throws {SyntaxError} When the source isn't valid JavaScript.
 * @throws {TypeError} When the source doesn't evaluate to a function.
 */
export function compileResponseFunction(source: string): ResponseFunction {
  // The source is evaluated as `(source)`, where a statement's semicolon
  // would be a syntax error. The newline keeps a trailing line comment from
  // swallowing the parenthesis.
  const expression = source.trimEnd().replace(/;$/, '');
  const value: unknown = parse(expression).runInThisContext();
  if (!isResponseFunction(value)) {
    throw new TypeError(
      `The source must be a function expression, such as async ({ args }) => ({ content: [] }), but it evaluates to ${describeValue(value)}`,
    );
  }
  return value;
}

/**
 * Describes an error thrown by compiling or calling a response function:
 * its name, message and, when the stack shows it, the line in the source.
 *
 * @param error - What was thrown.
 */
export function describeFunctionError(error: unknown): string {
  if (!(error instanceof Error)) {
    return `Thrown value: ${String(error)}`;
  }
  const line = lineOf(error);
  const at = line === undefined ? '' : ` (line ${line})`;
  return `${error.name}${at}: ${error.message}`;
}

/**
 * Line of the source an error points at. A syntax error's stack starts with
 * `response-function.js:<line>`; a runtime error's has a frame ending in
 * `response-function.js:<line>:<column>`.
 */
const lineOf = (error: Error): number | undefined => {
  const match = new RegExp(
    `${RESPONSE_FUNCTION_FILENAME.replace('.', '\\.')}:(\\d+)`,
  ).exec(error.stack ?? '');
  return match === null ? undefined : Number(match[1]);
};

const SCRIPT_OPTIONS = { filename: RESPONSE_FUNCTION_FILENAME };

/**
 * Compiles `(expression)`. When that fails and the expression alone has a
 * syntax error too, throws the expression's own: it points at the user's
 * text, not at the parenthesis around it. Compiling never runs anything.
 */
const parse = (expression: string): Script => {
  try {
    return new Script(`(${expression}\n)`, SCRIPT_OPTIONS);
  } catch (wrapped) {
    new Script(expression, SCRIPT_OPTIONS);
    throw wrapped;
  }
};

const isResponseFunction = (value: unknown): value is ResponseFunction =>
  typeof value === 'function';

const describeValue = (value: unknown): string =>
  value === null ? 'null' : `a value of type ${typeof value}`;
