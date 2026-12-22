// Deletes the given paths: `rm -rf` that also runs where npm uses cmd.exe (Windows).
import { rmSync } from 'node:fs'

for (const path of process.argv.slice(2)) rmSync(path, { recursive: true, force: true })
