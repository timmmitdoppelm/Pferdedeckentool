import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export function assetList(swSource) {
  const block = swSource.match(/const ASSETS = \[([\s\S]*?)\];/);
  if (!block) throw new Error('ASSETS fehlt in sw.js');
  return [...block[1].matchAll(/'([^']*)'/g)].map((match) => match[1]);
}

export function fileForAsset(asset) {
  if (asset === './' || asset === './index.html') return 'index.html';
  return asset.replace(/^\.\//, '');
}

export function cacheNameFor(swSource) {
  const hash = createHash('sha256');
  for (const asset of assetList(swSource)) {
    hash.update(asset);
    hash.update('\0');
    hash.update(readFileSync(join(root, fileForAsset(asset))));
  }
  return 'stalllaterne-' + hash.digest('hex').slice(0, 10);
}

export function stampCacheName(swSource) {
  const name = cacheNameFor(swSource);
  const next = swSource.replace(/const CACHE = 'stalllaterne-[^']+';/, "const CACHE = '" + name + "';");
  if (!next.includes("const CACHE = '" + name + "'")) throw new Error('CACHE-Zeile fehlt in sw.js');
  return { name, source: next, changed: next !== swSource };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const path = join(root, 'sw.js');
  const current = readFileSync(path, 'utf8');
  const stamped = stampCacheName(current);
  if (stamped.changed) writeFileSync(path, stamped.source);
  console.log(stamped.name);
}
