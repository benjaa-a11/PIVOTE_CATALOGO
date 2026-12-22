declare module 'node:fs/promises' {
  export function readFile(path: string, encoding: 'utf8'): Promise<string>;
  export function writeFile(path: string, data: string, encoding?: 'utf8'): Promise<void>;
  export function appendFile(path: string, data: string, encoding?: 'utf8'): Promise<void>;
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>;
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  const fsPromises: {
    readFile: typeof readFile;
    writeFile: typeof writeFile;
    appendFile: typeof appendFile;
    mkdir: typeof mkdir;
    rm: typeof rm;
  };
  export default fsPromises;
}

declare module 'node:path' {
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
  export function dirname(p: string): string;
  const pathMod: {
    join: typeof join;
    resolve: typeof resolve;
    dirname: typeof dirname;
  };
  export default pathMod;
}

declare module 'node:crypto' {
  export interface Hash {
    update(data: string | Uint8Array, encoding?: 'utf8'): Hash;
    digest(encoding: 'hex' | 'base64'): string;
  }
  export function createHash(algorithm: string): Hash;
}
