import fs from 'node:fs';
import path from 'node:path';

export const IS_VERCEL = Boolean(process.env.VERCEL);

export function getBundledDataDir(): string {
  return path.resolve(process.cwd(), 'data');
}

export function getWritableDataDir(): string {
  if (IS_VERCEL) {
    const tmpDir = '/tmp/dtb_data';
    fs.mkdirSync(tmpDir, { recursive: true });
    return tmpDir;
  }
  const localDir = getBundledDataDir();
  fs.mkdirSync(localDir, { recursive: true });
  return localDir;
}

export function getUploadsRootDir(): string {
  const dir = path.join(getWritableDataDir(), 'uploads');
  fs.mkdirSync(path.join(dir, 'products'), { recursive: true });
  return dir;
}
