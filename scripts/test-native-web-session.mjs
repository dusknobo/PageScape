import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const output = path.join(root, '.test-build/native-web-session.test.cjs');
await mkdir(path.dirname(output), {recursive: true});
await build({
  absWorkingDir: root, entryPoints: [path.join(root, 'tests/native-web-session.test.ts')], bundle: true, outfile: output,
  format: 'cjs', platform: 'node', target: 'node22', legalComments: 'none',
  plugins: [{name: 'fake-native-session', setup(builder) {
    builder.onResolve({filter: /^(electron|node:dns\/promises)$/}, args => ({path: args.path, namespace: 'fake-native-session'}));
    builder.onLoad({filter: /.*/, namespace: 'fake-native-session'}, args => ({loader: 'js', contents: args.path === 'electron'
      ? 'module.exports = new Proxy({}, { get: (_target, key) => globalThis.__nativeWebSessionElectron[key] });'
      : 'module.exports = {lookup: (...args) => globalThis.__nativeWebSessionLookup(...args)};'}));
  }}],
});
const result = spawnSync(process.execPath, ['--test', output], {cwd: root, stdio: 'inherit'});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
