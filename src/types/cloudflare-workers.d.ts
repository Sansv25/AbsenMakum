declare module 'cloudflare:workers' {
  export class DurableObject {
    protected ctx: DurableObjectState;
    protected env: Record<string, unknown>;
    constructor(ctx: DurableObjectState, env: Record<string, unknown>);
  }

  export interface DurableObjectState {
    storage: {
      get<T = unknown>(key: string): Promise<T | undefined>;
      put<T = unknown>(key: string, value: T): Promise<void>;
      delete(key: string): Promise<boolean>;
    };
  }

  export interface DurableObjectStub {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  }

  export interface DurableObjectNamespace {
    idFromName(name: string): unknown;
    get(id: unknown): DurableObjectStub;
  }

  export const env: Record<string, unknown> & {
    BOT_GATE?: DurableObjectNamespace;
  };
}
