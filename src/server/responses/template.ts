import jsone from 'json-e';

import { type FieldError } from '@/shared/api';

/**
 * Values a response template can reference. More keys (session, clientInfo,
 * …) can be added later without breaking existing templates.
 */
export type TemplateContext = {
  /** The `arguments` of the `tools/call` request. */
  args: Record<string, unknown>;
};

/** Outcome of rendering a response template. */
export type RenderResult =
  | {
      /** The template rendered. */
      ok: true;
      /** What it rendered to; not checked to be a `CallToolResult`. */
      output: unknown;
    }
  | {
      /** json-e failed to render the template. */
      ok: false;
      /** What went wrong; the path is the node of the template it is about. */
      errors: FieldError[];
    };

/**
 * Renders a json-e template. Never throws: a failure is reported in the
 * result.
 *
 * @param template - A JSON value; keys starting with `$` are json-e operators.
 * @param context - Values the template can reference.
 */
export function renderTemplate(
  template: unknown,
  context: TemplateContext,
): RenderResult {
  try {
    return { ok: true, output: render(template, context) };
  } catch (error) {
    return { ok: false, errors: [describeRenderError(error)] };
  }
}

const render = (template: unknown, context: TemplateContext): unknown => {
  // json-e only accepts objects, arrays and strings at the root; anything
  // else renders to itself.
  if (
    (typeof template === 'object' && template !== null) ||
    typeof template === 'string'
  ) {
    const output: unknown = jsone(template, context);
    return output;
  }
  return template;
};

const describeRenderError = (error: unknown): FieldError => {
  if (!(error instanceof Error)) {
    return { path: '', message: `Template error: ${String(error)}` };
  }
  const location =
    'location' in error && Array.isArray(error.location)
      ? error.location.join('')
      : '';
  const kind = error.name === 'Error' ? 'Template error' : error.name;
  return {
    path: location.replace(/^\./, ''),
    message: `${kind}: ${error.message}`,
  };
};
