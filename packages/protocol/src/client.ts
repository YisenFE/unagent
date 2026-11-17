import type { MethodName, Methods, NotificationName, Notifications } from './methods.ts';
import type { RpcPeer } from './peer.ts';

/** Typed wrapper over a peer for clients. */
export interface TypedClient {
  call<M extends MethodName>(method: M, params: Methods[M]['params']): Promise<Methods[M]['result']>;
  on<N extends NotificationName>(method: N, handler: (params: Notifications[N]) => void): void;
}

export const typedClient = (peer: RpcPeer): TypedClient => {
  const handlers = new Map<string, ((params: never) => void)[]>();
  peer.onNotification = (method, params) => {
    for (const handler of handlers.get(method) ?? []) handler(params as never);
  };
  return {
    call: (method, params) => peer.request(method, params) as Promise<never>,
    on(method, handler) {
      handlers.set(method, [...(handlers.get(method) ?? []), handler as (params: never) => void]);
    },
  };
};
