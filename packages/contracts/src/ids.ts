declare const brand: unique symbol;

/** Opaque id that crosses process, storage or wire boundaries. */
export type Branded<T, B extends string> = T & { readonly [brand]: B };

export type SessionId = Branded<string, 'SessionId'>;
export type TurnId = Branded<string, 'TurnId'>;
export type CallId = Branded<string, 'CallId'>;
export type InputId = Branded<string, 'InputId'>;
export type RequestId = Branded<string, 'RequestId'>;

export const asSessionId = (value: string): SessionId => value as SessionId;
export const asTurnId = (value: string): TurnId => value as TurnId;
export const asCallId = (value: string): CallId => value as CallId;
export const asInputId = (value: string): InputId => value as InputId;
export const asRequestId = (value: string): RequestId => value as RequestId;

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/** JSON Schema subset used for tool input; validated by a SchemaValidator service. */
export type JsonSchema = JsonObject;

export type Disposer = () => void | Promise<void>;
