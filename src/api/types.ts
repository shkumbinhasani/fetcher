import { StandardSchemaV1 } from "@standard-schema/spec";
import { ApiErrorStatic } from "../errors/base";

export interface FetcherRequestInit<TResponse extends StandardSchemaV1 | undefined = undefined> extends RequestInit {
  /** Milliseconds to wait for the request, including body reads and schema validation. */
  timeout?: number;
  schema?: TResponse;
  errors?: ApiErrorStatic<any>[];
  fetch?: FetchFunction;
}

export type FetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type InferResponse<T extends StandardSchemaV1 | undefined> = 
  T extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<T> : unknown;
