import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CliError } from './errors.ts'
import { packageFields, template } from './template.ts'

export interface CreateOptions {
  dir: string
  /**
   * Path to a local Bolide checkout: the new project depends on its packages
   * through `file:` links. Without it, the published versions are used.
   */
  local?: string
  /** Write into a directory that already has files. Existing files are kept, never overwritten. */
  force?: boolean
  /**
   * `default` (an API with one module), or the shared-lists todos app (Postgres, live sync) with a UI in `react`,
   * `vue`, `svelte` or `solid`. `todos` is the React one.
   */
  template?: string
}

export const templates = ['default', 'react', 'vue', 'svelte', 'solid'] as const
const aliases: Record<string, string> = { todos: 'react' }

/** Writes a new project. Refuses a non-empty directory unless `force` is set. */
export async function create(options: CreateOptions) {
  const dir = resolve(options.dir)
  const name = packageName(basename(dir))
  const local = options.local && resolve(options.local)
  const kind = aliases[options.template ?? ''] ?? options.template ?? 'default'
  if (!(templates as readonly string[]).includes(kind)) throw new CliError(`unknown template "${kind}". Pick one of: ${templates.join(', ')}.`)
  if (local && !existsSync(join(local, 'packages', 'core', 'package.json'))) {
    throw new CliError(`--local ${local} is not a Bolide checkout (no packages/core/package.json there).`)
  }
  const existing = await readdir(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return []
    if (e.code === 'ENOTDIR') throw new CliError(`${dir} is a file. Pick a directory name.`)
    if (e.code === 'EACCES') throw new CliError(`can't read ${dir}: permission denied.`)
    throw e
  })
  if (existing.length && !options.force) {
    throw new CliError(`${dir} is not empty. Pick another directory or pass --force to write into it.`)
  }
  // Core and CLI are released together, so a project pins the version that generated it.
  const link = (pkg: string) => (local ? `file:${relative(dir, join(local, 'packages', pkg)).split(sep).join('/')}` : `^${cliVersion()}`)
  const files = kind === 'default' ? template({ name, core: link('core'), cli: link('cli') }) : await example(kind, name, link)
  const written: string[] = []
  const kept: string[] = []
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path)
    // --force adds the scaffold around existing files; it never overwrites them.
    if (existsSync(target)) {
      kept.push(path)
      continue
    }
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content)
    written.push(path)
  }
  const fields = kind === 'default' ? packageFields({ core: link('core'), cli: link('cli') }) : pick(JSON.parse(files['package.json']!), ['scripts', 'bolide', 'dependencies', 'devDependencies'])
  return { dir, name, template: kind, files: written, kept, packageFields: fields }
}

type Deps = Record<string, string>
type Package = Record<string, unknown> & { scripts?: Deps; dependencies?: Deps; devDependencies?: Deps }

/** What the React UI of examples/todos brings; another starter swaps it for its own. */
const reactOnly = ['react', 'react-dom', '@bolide/react', '@types/react', '@types/react-dom', '@vitejs/plugin-react']

/**
 * The todos app: examples/todos (shipped in templates/ by the build, read from the checkout when running from
 * source) is the React starter. The others are it with the UI from starters/<ui>: the files there replace the
 * React client, and their package.json adds scripts and dependencies.
 */
async function example(kind: string, name: string, link: (pkg: string) => string) {
  const shipped = fileURLToPath(new URL('../templates/todos/', import.meta.url))
  const files = await readTree(existsSync(shipped) ? shipped : fileURLToPath(new URL('../../../examples/todos/', import.meta.url)))
  const pkg = JSON.parse(files['package.json']!) as Package
  if (kind !== 'react') {
    const ui = await readTree(fileURLToPath(new URL(`../starters/${kind}/`, import.meta.url)))
    for (const path of Object.keys(files)) if (path.startsWith('src/client/') && path !== 'src/client/style.css') delete files[path]
    const extra = JSON.parse(ui['package.json']!) as Package
    delete ui['package.json']
    Object.assign(files, ui)
    for (const key of ['dependencies', 'devDependencies'] as const) {
      const deps = Object.fromEntries(Object.entries(pkg[key] ?? {}).filter(([d]) => !reactOnly.includes(d)))
      pkg[key] = sorted({ ...deps, ...extra[key] })
    }
    pkg.scripts = { ...pkg.scripts, ...extra.scripts }
    const label = kind[0]!.toUpperCase() + kind.slice(1)
    files['README.md'] = files['README.md']!.replace('--template react', `--template ${kind}`).replace('@bolide/react', `@bolide/${kind}`).replaceAll('React', label)
  }
  pkg.name = name
  for (const deps of [pkg.dependencies, pkg.devDependencies]) for (const dep of Object.keys(deps ?? {})) if (dep.startsWith('@bolide/')) deps![dep] = link(dep.slice('@bolide/'.length))
  files['package.json'] = JSON.stringify(pkg, null, 2) + '\n'
  return files
}

async function readTree(root: string) {
  const files: Record<string, string> = {}
  const walk = async (rel: string) => {
    for (const e of await readdir(join(root, rel), { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist') continue
      const path = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) await walk(path)
      else files[path === '_gitignore' ? '.gitignore' : path] = await readFile(join(root, path), 'utf8')
    }
  }
  await walk('')
  return files
}

const sorted = (deps: Deps) => Object.fromEntries(Object.entries(deps).sort(([a], [b]) => a.localeCompare(b)))

const pick = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]))

/** npm package names are lowercase and URL-safe. */
function packageName(dirName: string) {
  const name = dirName
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+|-+$/g, '')
  if (!name) throw new CliError(`can't derive a package name from "${dirName}". Use a directory name with letters or digits.`)
  return name
}

function cliVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  return pkg.version
}
