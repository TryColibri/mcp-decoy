import { describe, expect, it } from 'vitest';

import { type ResponseContext } from './function';
import { checkResponse, DEFAULT_RESPONSE, respond } from './respond';

const context = (args: Record<string, unknown> = {}): ResponseContext => ({
  args,
  signal: new AbortController().signal,
});

const OK = { content: [{ type: 'text', text: 'ok' }] };

describe('respond', () => {
  it('returns a static result as is', async () => {
    await expect(
      respond({ type: 'static', result: OK }, context()),
    ).resolves.toEqual(OK);
  });

  it('renders a template with the arguments', async () => {
    await expect(
      respond(
        {
          type: 'template',
          template: { content: [{ type: 'text', text: '${args.city}' }] },
        },
        context({ city: 'Paris' }),
      ),
    ).resolves.toEqual({ content: [{ type: 'text', text: 'Paris' }] });
  });

  it('echoes the arguments with the default response', async () => {
    await expect(respond(DEFAULT_RESPONSE, context({ a: 1 }))).resolves.toEqual(
      { content: [{ type: 'text', text: '{"a":1}' }] },
    );
  });

  it('calls a function with the arguments and the signal', async () => {
    const controller = new AbortController();
    controller.abort();

    const result = await respond(
      {
        type: 'function',
        source: `({ args, signal }) => ({
          content: [{ type: 'text', text: args.city + ' ' + signal.aborted }],
        })`,
      },
      { args: { city: 'Paris' }, signal: controller.signal },
    );

    expect(result).toEqual({ content: [{ type: 'text', text: 'Paris true' }] });
  });

  it('awaits an async function', async () => {
    await expect(
      respond(
        {
          type: 'function',
          source: `async () => {
            await new Promise((resolve) => setTimeout(resolve, 1));
            return { content: [] };
          }`,
        },
        context(),
      ),
    ).resolves.toEqual({ content: [] });
  });

  it('rethrows an error with a numeric code for the SDK to answer', async () => {
    await expect(
      respond(
        {
          type: 'function',
          source:
            "() => { throw Object.assign(new Error('Nope'), { code: -32000 }); }",
        },
        context(),
      ),
    ).rejects.toMatchObject({ message: 'Nope', code: -32000 });
  });

  it('reports any other thrown error as a tool error with its line', async () => {
    const result = await respond(
      {
        type: 'function',
        source: "() => {\n  throw new RangeError('Too far');\n}",
      },
      context(),
    );

    expect(result).toEqual({
      isError: true,
      content: [
        {
          type: 'text',
          text: 'MCP Decoy: the response function of this tool threw an error.\nRangeError (line 2): Too far',
        },
      ],
    });
  });

  it('reports a function that does not compile as a tool error', async () => {
    const result = await respond(
      { type: 'function', source: '() => {' },
      context(),
    );

    expect(result).toMatchObject({
      isError: true,
      content: [
        {
          text: expect.stringMatching(
            /^MCP Decoy: the response function of this tool failed to compile\.\nSyntaxError/,
          ),
        },
      ],
    });
  });

  it('reports a template that fails to render as a tool error', async () => {
    const result = await respond(
      {
        type: 'template',
        template: { content: [{ type: 'text', text: '${args.city.name}' }] },
      },
      context(),
    );

    expect(result).toMatchObject({
      isError: true,
      content: [
        {
          text: expect.stringMatching(
            /^MCP Decoy: the response template of this tool failed to render\.\ncontent\[0\]\.text: /,
          ),
        },
      ],
    });
  });

  it('reports output that is not a CallToolResult as a tool error', async () => {
    const result = await respond(
      { type: 'function', source: "() => ({ content: 'nope' })" },
      context(),
    );

    expect(result).toEqual({
      isError: true,
      content: [
        {
          type: 'text',
          text: expect.stringMatching(
            /^MCP Decoy: the function response of this tool is not a valid CallToolResult\.\ncontent: Not a valid CallToolResult: /,
          ),
        },
      ],
    });
  });
});

describe('checkResponse', () => {
  it('accepts a valid static result', () => {
    expect(checkResponse({ type: 'static', result: OK })).toEqual([]);
  });

  it('reports a static result that is not a CallToolResult', () => {
    expect(
      checkResponse({ type: 'static', result: { content: [{ type: 'x' }] } }),
    ).toEqual([
      expect.objectContaining({
        path: expect.stringMatching(/^response\.result\.content/),
        message: expect.stringContaining('Not a valid CallToolResult'),
      }),
    ]);
  });

  it('reports a static result that is not an object', () => {
    expect(checkResponse({ type: 'static', result: 42 })).toEqual([
      { path: 'response.result', message: expect.any(String) },
    ]);
  });

  it('accepts a function that compiles', () => {
    expect(checkResponse(DEFAULT_RESPONSE)).toEqual([]);
  });

  it('accepts a function whose source ends with a line comment', () => {
    expect(
      checkResponse({
        type: 'function',
        source: '() => ({ content: [] }) // ok',
      }),
    ).toEqual([]);
  });

  it('accepts a function followed by a semicolon, as formatters write it', () => {
    expect(
      checkResponse({ type: 'function', source: '() => ({ content: [] });\n' }),
    ).toEqual([]);
  });

  it('reports a syntax error with its line', () => {
    expect(
      checkResponse({ type: 'function', source: '() => {\n  return (;\n}' }),
    ).toEqual([
      {
        path: 'response.source',
        message: expect.stringMatching(/^SyntaxError \(line 2\): /),
      },
    ]);
  });

  it('reports an unfinished function where it ends, not at the wrapper', () => {
    expect(checkResponse({ type: 'function', source: '() => {' })).toEqual([
      {
        path: 'response.source',
        message: 'SyntaxError (line 1): Unexpected end of input',
      },
    ]);
  });

  it('reports a source that is not a function', () => {
    expect(
      checkResponse({ type: 'function', source: '{ content: [] }' }),
    ).toEqual([
      {
        path: 'response.source',
        message: expect.stringContaining('must be a function expression'),
      },
    ]);
  });

  it('does not check templates', () => {
    expect(checkResponse({ type: 'template', template: { $foo: 1 } })).toEqual(
      [],
    );
  });
});
