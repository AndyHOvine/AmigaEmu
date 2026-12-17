// npm test: the machine's API with its 68000 test programs (api.mjs), the blitter (blitter.mjs), the sprites
// (sprites.mjs), AGA (aga.mjs), Paula (paula.mjs), the floppy drives and disks (floppy.mjs), the A1200's 68EC020 (cpu020.mjs)
// and the SingleStepTests 68000 suite when it is there (cpu-tests.mjs; fetch-cpu-tests.mjs gets
// it, or STEmu's copy beside this project is used). `npm test -- --quick` runs 200 of each CPU
// file's tests. GPL v2 or later, see LICENSE.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const quick = process.argv.includes('--quick');
const tests = [['api.mjs'], ['blitter.mjs'], ['sprites.mjs'], ['aga.mjs'], ['paula.mjs'], ['floppy.mjs', ...(quick ? ['--quick'] : [])], ['cpu020.mjs'], ['cpu-tests.mjs', '--show', '0', ...(quick ? ['--quick'] : [])]];
let failed = 0;
for (const [t, ...args] of tests) {
  const file = fileURLToPath(new URL(t, import.meta.url));
  if (!fs.existsSync(file)) continue;
  console.log(`\n=== ${t}`);
  const r = spawnSync(process.execPath, [file, ...args], { stdio: 'inherit' });
  if (r.status !== 0) failed++;
}
console.log(failed ? `\n${failed} test file(s) failed` : '\nall tests passed');
process.exit(failed ? 1 : 0);
