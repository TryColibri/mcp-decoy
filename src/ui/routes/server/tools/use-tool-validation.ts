import { useEffect, useMemo, useRef, useState } from 'react';

import {
  checkInputSchema,
  checkResponse,
  type FieldIssue,
  type ResponseType,
} from './tool-form';

/**
 * After a field is validated, further edits wait this long before the next
 * validation.
 */
export const VALIDATION_GRACE_MS = 400;

/** Params of `useToolValidation`. */
export type ToolValidationParams = {
  /** Input schema text as typed. */
  inputSchema: string;
  /** Kind of the response. */
  responseType: ResponseType;
  /** Response text as typed. */
  response: string;
};

/** Live validation of the input schema and the response. */
export type ToolValidation = {
  /** Why the input schema is invalid, if it is. */
  inputSchemaIssue: FieldIssue | undefined;
  /** Why the response is invalid, if it is. */
  responseIssue: FieldIssue | undefined;
};

/**
 * Validates the input schema and the response while they are
 * edited, not on save. The first edit is validated immediately; edits during
 * the next `VALIDATION_GRACE_MS` are not validated one by one, only the latest
 * text once the grace period ends.
 *
 * @param params - The field texts.
 */
export function useToolValidation({
  inputSchema,
  responseType,
  response,
}: ToolValidationParams): ToolValidation {
  const settledSchema = useThrottled(inputSchema);
  // The kind travels with its text, so a text is never checked as another kind.
  const typed = useMemo(
    () => ({ type: responseType, text: response }),
    [responseType, response],
  );
  const settledResponse = useThrottled(typed);
  return {
    inputSchemaIssue: checkInputSchema(settledSchema),
    responseIssue: checkResponse(settledResponse.type, settledResponse.text),
  };
}

/**
 * Follows `value`, but at most once per `VALIDATION_GRACE_MS`: the first
 * change goes through at once, later ones are held and only the latest is
 * applied when the grace period ends.
 */
const useThrottled = <T>(value: T): T => {
  const [settled, setSettled] = useState(value);
  const settledAt = useRef(0);

  useEffect(() => {
    if (value === settled) {
      return undefined;
    }
    const apply = () => {
      settledAt.current = Date.now();
      setSettled(value);
    };
    const wait = settledAt.current + VALIDATION_GRACE_MS - Date.now();
    if (wait <= 0) {
      apply();
      return undefined;
    }
    const timer = setTimeout(apply, wait);
    return () => {
      clearTimeout(timer);
    };
  }, [value, settled]);

  return settled;
};
