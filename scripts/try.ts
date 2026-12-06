// Dev helper: run commands through the simulator and print the output.
//   npx tsx scripts/try.ts [--fixture linear] 'jj log' 'echo hi > a' 'jj st'
import { run } from '../src/engine/shell.ts';
import { loadFixture } from '../src/engine/fixtures.ts';

const args = process.argv.slice(2);
let fixture = 'empty';
if (args[0] === '--fixture') {
  fixture = args[1];
  args.splice(0, 2);
}
const s = loadFixture(fixture);
for (const l of args) {
  console.log('$ ' + l);
  for (const line of run(s, l).lines) console.log(line.map((x) => x.t).join(''));
}
