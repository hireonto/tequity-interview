import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { emptyState, PersistedState } from './types.js';

export class JsonStore {
  constructor(private readonly path: string) {}

  async load(): Promise<PersistedState> {
    let raw: string;
    try {
      raw = await readFile(this.path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return emptyState();
      throw err;
    }
    return JSON.parse(raw) as PersistedState;
  }

  async save(state: PersistedState): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });

    const tmpPath = `${this.path}.tmp`;
    await writeFile(tmpPath, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
    await rename(tmpPath, this.path);
  }
}
