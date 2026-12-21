import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { PACKAGE_FILES } from './package-files.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(await readFile(path.join(root, 'plugin.json'), 'utf8'));
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
assert.equal(manifest.name, 'PageScape', 'The package ID matches the single GitHub repository');
assert.equal(manifest.version, pkg.version); assert.equal(pkg.version, lock.version); assert.equal(pkg.version, lock.packages[''].version);
assert.equal(manifest.url, 'https://github.com/dusknobo/PageScape', 'The marketplace and source use the single PageScape repository');
assert.equal(new URL(manifest.url).pathname.split('/').at(-1), manifest.name);
assert.match(manifest.displayName.default, /PageScape/);
for (const field of ['displayName', 'description', 'readme']) {
  assert.ok(manifest[field].default?.trim(), `${field}.default is required`);
  for (const [locale, value] of Object.entries(manifest[field])) {
    if (locale !== 'default') assert.equal(Intl.getCanonicalLocales(locale)[0], locale, 'Use canonical BCP 47 locale keys');
    assert.ok(typeof value === 'string' && value.trim(), `${field}.${locale} must be non-empty text`);
  }
}
const bytes = await readFile(path.join(root, 'package.zip'));
const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
const files = Object.values(zip.files).filter(file => !file.dir).map(file => file.name).sort();
assert.deepEqual(files, [...PACKAGE_FILES].sort(), 'Only explicitly allowed release files may be packaged');
const installer = await readFile(path.join(root, 'scripts', 'install.ps1'), 'utf8');
const installFiles = installer.match(/^\$files = @\((.*)\)\r?$/m)?.[1];
assert.ok(installFiles, 'Expected the PowerShell installer file list');
assert.deepEqual([...installFiles.matchAll(/'([^']+)'/g)].map(match => match[1]).sort(), files,
  'The PowerShell installer must copy exactly the same files as package.zip');
for (const name of Object.values(manifest.readme)) assert.ok(files.includes(name), `Declared README is packaged: ${name}`);
for (const [field, limit] of [['icon', 64 * 1024], ['preview', 512 * 1024]]) {
  const name = manifest[field];
  assert.ok(name && !name.includes('/') && !name.includes('\\'), `${field} must be at the package root`);
  const data = await zip.file(name).async('nodebuffer');
  assert.ok(data.length <= limit, `${field} is within the marketplace size limit`);
  assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${field} is a PNG image`);
}
for (const name of files) {
  assert.ok(!name.includes('..') && !name.startsWith('/') && !name.includes('\\'));
  const data = await zip.file(name).async('nodebuffer');
  assert.deepEqual(data, await readFile(path.join(root, 'dist', name)), `Archive matches built file: ${name}`);
  if (!name.endsWith('.png')) {
    const text = data.toString('utf8');
    const localPath = /(?:\b[A-Z]:[\\/]|\/(?:Users|home)\/[^/]+\/)/i;
    const ipv4 = /(?:^|[^\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/;
    assert.ok(!localPath.test(text) && !ipv4.test(text), `Unexpected local path or literal IP address in ${name}`);
  }
}
const sha256 = createHash('sha256').update(bytes).digest('hex');
await writeFile(path.join(root, 'dist', 'SHA256SUMS'), `${sha256}  package.zip\n`);
console.log(JSON.stringify({ name: manifest.displayName.default, id: manifest.name, version: manifest.version, files: files.length, bytes: bytes.length, sha256 }));
