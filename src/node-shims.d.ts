declare namespace NodeJS { interface ErrnoException extends Error { code?: string } }
declare module 'node:fs/promises' {
  export function mkdir(path: string, options?: any): Promise<void>;
  export function readFile(path: string, encoding: string): Promise<string>;
  export function rename(oldPath: string, newPath: string): Promise<void>;
  export function writeFile(path: string, data: string, options?: any): Promise<void>;
  export function rm(path: string, options?: any): Promise<void>;
  export function mkdtemp(prefix: string): Promise<string>;
}
declare module 'node:path' { export function dirname(path: string): string; export function join(...parts: string[]): string; }
declare module 'node:crypto' { export function randomUUID(): string; }
declare module 'node:os' { export function tmpdir(): string; }
declare module 'node:test' { const test: (name: string, fn: () => any) => void; export default test; }
declare module 'node:assert/strict' { const assert: { equal(a: any, b: any): void }; export default assert; }
