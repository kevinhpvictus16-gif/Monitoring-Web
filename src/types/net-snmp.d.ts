declare module 'net-snmp' {
  export const Version1: number;
  export const Version2c: number;

  export interface SessionOptions {
    port?: number;
    retries?: number;
    timeout?: number;
    version?: number;
  }

  export interface Varbind {
    oid: string;
    type: number;
    value: string | number | Buffer;
  }

  export function isVarbindError(varbind: Varbind): boolean;
  export function varbindError(varbind: Varbind): string;

  export interface Session {
    on(event: 'error', listener: (error: Error) => void): this;
    get(
      oids: string[],
      callback: (error: Error | null, varbinds?: Varbind[]) => void,
    ): void;
    subtree(
      oid: string,
      maxRepetitions: number,
      feedCallback: (varbinds: Varbind[]) => boolean | void,
      doneCallback: (error: Error | null) => void,
    ): void;
    close(): void;
  }

  export function createSession(
    target: string,
    community: string,
    options?: SessionOptions,
  ): Session;
}
