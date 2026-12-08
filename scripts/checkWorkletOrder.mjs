#!/usr/bin/env node
/**
 * Guards a worklets-core rule that otherwise fails silently at runtime: a worklet captures its
 * closure when it is *defined*, so a worklet that calls a same-file function declared further down
 * captures `undefined` ("x is not a function" on the render thread). Mutual recursion is impossible.
 *
 *   npm run lint:worklets
 */
import fs from 'node:fs';
import path from 'node:path';

const files = [
  ...fs.readdirSync('src/engine').filter(f => f.endsWith('.ts')).map(f => path.join('src/engine', f)),
  'src/components/HDGameScene.tsx',
  'src/components/GarageShowroomScene.tsx',
];
let violations = 0;
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  const decls = [...src.matchAll(/^(?:export )?function (\w+)\s*[<(]/gm)].map(m => ({ name: m[1], start: m.index }));
  decls.forEach((d, i) => {
    const body = src.slice(d.start, i + 1 < decls.length ? decls[i + 1].start : src.length);
    if (!body.includes("'worklet'")) return;
    for (const callee of decls) {
      if (callee.name === d.name || callee.start < d.start) continue;
      if (new RegExp(`\\b${callee.name}\\s*\\(`).test(body)) {
        console.error(`${file}: worklet ${d.name}() calls ${callee.name}() which is declared later`);
        violations++;
      }
    }
  });
}
if (violations) process.exit(1);
console.log(`worklet declaration order OK (${files.length} files)`);
