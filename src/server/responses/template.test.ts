import { describe, expect, it } from 'vitest';

import { renderTemplate } from './template';

describe('renderTemplate', () => {
  it('interpolates arguments in strings', () => {
    const result = renderTemplate(
      { content: [{ type: 'text', text: 'Forecast for ${args.city}' }] },
      { args: { city: 'Paris' } },
    );

    expect(result).toEqual({
      ok: true,
      output: { content: [{ type: 'text', text: 'Forecast for Paris' }] },
    });
  });

  it('inserts structures with $eval', () => {
    const result = renderTemplate(
      { structuredContent: { $eval: 'args' } },
      { args: { days: [1, 2] } },
    );

    expect(result).toEqual({
      ok: true,
      output: { structuredContent: { days: [1, 2] } },
    });
  });

  it('escapes a literal $ with $$', () => {
    const result = renderTemplate(
      { content: [{ type: 'text', text: 'costs $${price}' }] },
      { args: {} },
    );

    expect(result).toEqual({
      ok: true,
      output: { content: [{ type: 'text', text: 'costs ${price}' }] },
    });
  });

  it('reports interpreter errors with their location', () => {
    const result = renderTemplate(
      { content: [{ type: 'text', text: '${args.city.name}' }] },
      { args: {} },
    );

    expect(result).toEqual({
      ok: false,
      errors: [
        {
          path: 'content[0].text',
          message: expect.stringContaining('city'),
        },
      ],
    });
  });

  it('reports reserved $ keys', () => {
    const result = renderTemplate({ $foo: 1 }, { args: {} });

    expect(result).toMatchObject({
      ok: false,
      errors: [{ message: expect.stringContaining('reserved') }],
    });
  });

  it('renders scalars to themselves', () => {
    expect(renderTemplate(42, { args: {} })).toEqual({ ok: true, output: 42 });
  });
});
