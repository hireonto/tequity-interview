import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { emptyState } from './types.js';
export class JsonStore {
    path;
    constructor(path) {
        this.path = path;
    }
    async load() {
        let raw;
        try {
            raw = await readFile(this.path, 'utf8');
        }
        catch (err) {
            if (err.code === 'ENOENT')
                return emptyState();
            throw err;
        }
        return JSON.parse(raw);
    }
    async save(state) {
        await mkdir(dirname(this.path), { recursive: true });
        const tmpPath = `${this.path}.tmp`;
        await writeFile(tmpPath, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
        await rename(tmpPath, this.path);
    }
}
