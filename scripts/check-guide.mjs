// Typechecks the code in docs/guide: on each page, the ```ts and ```tsx blocks put together make one module (a .tsx
// one if there is JSX), so the guide's examples stay in step with the packages. Imports are merged, relative imports
// are dropped (a page's blocks share one module), and a block marked ```ts nocheck is left out. A page that builds on
// another's code says so with <!-- check after: other.md -->.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const guide = join(root, 'docs/guide')
const out = join(guide, '.check')
rmSync(out, { recursive: true, force: true })
mkdirSync(out)

let modules = 0
function code(page) {
  const text = readFileSync(join(guide, page), 'utf8')
  const after = /<!-- check after: (\S+\.md) -->/.exec(text)?.[1]
  const found = after ? code(after) : { codes: [], jsx: false }
  for (const [, lang, rest, block] of [...text.matchAll(/^```(\S+)([^\n]*)\n([\s\S]*?)^```$/gm)]) {
    if ((lang === 'ts' || lang === 'tsx') && !rest.trim().split(/\s+/).includes('nocheck')) {
      found.codes.push(block)
      found.jsx ||= lang === 'tsx'
    }
  }
  return found
}

for (const page of readdirSync(guide).filter((f) => f.endsWith('.md'))) {
  const { codes: all, jsx } = code(page)
  const blocks = { ts: all }
  for (const [lang, codes] of Object.entries(blocks)) {
    if (!codes.length) continue
    const named = new Map() // module -> Set of specifiers
    const other = new Set()
    const body = []
    for (const line of codes.join('\n').split('\n')) {
      const m = /^import (type )?\{([^}]*)\} from '([^']+)'$/.exec(line)
      const relative = /^import .* from '\.\.?\//.test(line)
      if (relative) continue
      if (m) {
        const set = named.get(m[3]) ?? new Set()
        for (const s of m[2].split(',').map((s) => s.trim()).filter(Boolean)) set.add(m[1] && !s.startsWith('type ') ? `type ${s}` : s)
        named.set(m[3], set)
      } else if (/^import /.test(line)) other.add(line)
      else body.push(line)
    }
    const imports = [...other, ...[...named].map(([from, names]) => `import { ${[...names].join(', ')} } from '${from}'`)]
    writeFileSync(join(out, `${page.replace(/\.md$/, '')}.${jsx ? 'tsx' : lang}`), `${imports.join('\n')}\n\n${body.join('\n')}\nexport {}\n`)
    modules++
  }
}
writeFileSync(
  join(out, 'tsconfig.json'),
  JSON.stringify({ extends: '../../../tsconfig.json', compilerOptions: { noUnusedLocals: false }, include: ['*.ts', '*.tsx'], exclude: [] }, null, 2),
)
try {
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(out, 'tsconfig.json')], { stdio: 'inherit' })
} catch {
  console.error(`check-guide: the code in docs/guide doesn't typecheck (see ${out})`)
  process.exit(1)
}
if (!process.env.KEEP_GUIDE_CHECK) rmSync(out, { recursive: true, force: true })
console.log(`check-guide: ${modules} modules from docs/guide typecheck`)
