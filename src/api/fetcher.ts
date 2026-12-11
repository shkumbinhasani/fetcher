import { StandardSchemaV1 } from "@standard-schema/spec";
import { ApiError, ApiErrorStatic, RequestFailedError, RequestTimeoutError } from "../errors/base";
import { FetcherRequestInit, InferResponse } from "./types";
import { validateSchema, SchemaValidationError } from "./validation";

/**
 * Type-safe fetch wrapper with Standard Schema validation and error handling
 */
export async function fetcher<TResponse extends StandardSchemaV1 | undefined = undefined>(
  input: RequestInfo | URL,
  init?: FetcherRequestInit<TResponse>
): Promise<InferResponse<TResponse>> {
  const { timeout, ...rest } = init || {};
  if (timeout === undefined) return request(input, rest);

  const caller = rest.signal === undefined && input !== null && typeof input === 'object' && 'signal' in input
    ? input.signal
    : rest.signal;
  const callerAbortError = () => {
    const reason = caller?.reason;
    const message = reason instanceof Error ? reason.message : 'The operation was aborted.';
    return new RequestFailedError(`Request failed: ${message}`);
  };
  if (caller?.aborted) throw callerAbortError();

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onCallerAbort: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    onCallerAbort = () => {
      reject(callerAbortError());
      controller.abort(caller?.reason);
    };
    caller?.addEventListener('abort', onCallerAbort, { once: true });
    timer = setTimeout(() => {
      reject(new RequestTimeoutError(timeout));
      controller.abort();
    }, timeout);
  });

  try {
    // Aborting fetch cannot interrupt an asynchronous schema validator.
    return await Promise.race([
      interrupted,
      request(input, { ...rest, signal: controller.signal }),
    ]);
  } finally {
    clearTimeout(timer);
    if (onCallerAbort) caller?.removeEventListener('abort', onCallerAbort);
  }
}

async function request<TResponse extends StandardSchemaV1 | undefined>(
  input: RequestInfo | URL,
  init?: FetcherRequestInit<TResponse>
): Promise<InferResponse<TResponse>> {
  try {
    // Extract our custom properties
    const { schema, errors, fetch: send = globalThis.fetch, ...requestInit } = init || {};
    
    // Make request
    const response = await send(input, requestInit);
    
    // Handle errors
    if (!response.ok) {
      await handleErrorResponse(response, errors);
    }
    
    // Parse successful response
    return parseResponse(response, schema);
    
  } catch (error) {
    // Re-throw API errors as-is
    if (error instanceof ApiError) throw error;

    // Pass through errors already produced by this library
    if (error instanceof RequestFailedError) throw error;

    // Handle validation errors
    if (error instanceof SchemaValidationError) {
      throw new Error(`Response validation failed: ${error.message}`);
    }

    // Handle other errors
    throw new RequestFailedError(
      `Request failed: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

async function handleErrorResponse(
  response: Response,
  errorTypes?: ApiErrorStatic<any>[]
): Promise<never> {
  // Default error if no custom errors provided
  if (!errorTypes?.length) {
    throw new RequestFailedError(
      `Request failed: ${response.status} ${response.statusText}`,
      response.status,
      response.statusText,
      response
    );
  }

  // Find matching error types for this status code
  const matchingErrors = errorTypes.filter(E => E.statusCode === response.status);
  if (!matchingErrors.length) {
    throw new RequestFailedError(
      `Request failed: ${response.status} ${response.statusText}`,
      response.status,
      response.statusText,
      response
    );
  }

  // Try to parse response body
  let responseData: unknown;
  try {
    responseData = await response.json();
  } catch {
    throw new RequestFailedError(
      `Request failed: ${response.status} ${response.statusText}`,
      response.status,
      response.statusText,
      response
    );
  }

  // Try each matching error schema
  for (const ErrorClass of matchingErrors) {
    try {
      const validatedData = await validateSchema(ErrorClass.schema, responseData);
      throw new ErrorClass(response.statusText, validatedData, response);
    } catch (error) {
      // If it's not a validation error, re-throw
      if (!(error instanceof SchemaValidationError)) {
        throw error;
      }
      // Otherwise, continue to next error type
    }
  }

  // No schema matched
  throw new RequestFailedError(
    `Request failed: ${response.status} ${response.statusText} - No matching error schema`,
    response.status,
    response.statusText,
    response
  );
}

async function parseResponse<T extends StandardSchemaV1 | undefined>(
  response: Response,
  schema?: T
): Promise<InferResponse<T>> {
  if (response.status === 204 || response.headers.get('content-length') === '0') {
    return null as InferResponse<T>;
  }
  
  const data = await response.json();
  
  if (!schema) {
    return data as InferResponse<T>;
  }
  
  try {
    const validatedData = await validateSchema(schema, data);
    return validatedData as InferResponse<T>;
  } catch (error) {
    if (error instanceof SchemaValidationError) {
      console.error('Response validation failed:', {
        issues: error.issues,
        received: data
      });
    }
    throw error;
  }
}
