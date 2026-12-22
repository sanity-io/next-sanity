import {spawnSync} from 'node:child_process'
import {readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const workspaceConfigPath = fileURLToPath(new URL('../pnpm-workspace.yaml', import.meta.url))
const storeDirectory = fileURLToPath(new URL('../node_modules/.pnpm/', import.meta.url))
const studioViteCacheDirectory = fileURLToPath(
  new URL('../apps/studio/node_modules/.sanity/vite/', import.meta.url),
)
const packageSpec = process.argv[2]

/**
 * pkg.pr.new builds all report the same semver, so the bundler can pick up two
 * of them at once and the Studio dies on `Duplicate instances of context
 * "sanity/_singletons/…" with incompatible versions`. Drop previously installed
 * Studio copies and the Studio's Vite dependency cache before installing the
 * selected one.
 */
function removeStaleStudioBuilds() {
  rmSync(studioViteCacheDirectory, {force: true, recursive: true})

  let entries = []
  try {
    entries = readdirSync(storeDirectory)
  } catch {
    return
  }

  for (const entry of entries) {
    if (/^sanity@https?/.test(entry)) {
      rmSync(join(storeDirectory, entry), {force: true, recursive: true})
    }
  }
}

if (!packageSpec) {
  throw new Error(
    'Pass the Studio package version or pkg.pr.new URL, for example: ' +
      'pnpm test:e2e:install-studio 7.1.0',
  )
}

const major = /^[~^]?(\d+)(?:\.|$)/.exec(packageSpec)?.[1]
if (major && Number(major) < 7) {
  throw new Error(
    `Studio v${major} is not supported, the plugins in apps/studio require Studio v7 or later`,
  )
}

const originalConfig = readFileSync(workspaceConfigPath, 'utf8')
const selectedConfig = originalConfig.replace(
  /^  sanity: next$/m,
  `  sanity: '${packageSpec.replaceAll("'", "''")}'`,
)

if (selectedConfig === originalConfig) {
  throw new Error('Could not find the sanity override in pnpm-workspace.yaml')
}

const pnpmCli = process.env['npm_execpath']
if (!pnpmCli) {
  throw new Error('Run this script through pnpm')
}

try {
  writeFileSync(workspaceConfigPath, selectedConfig)
  removeStaleStudioBuilds()
  const installArgs = ['install', '--lockfile=false', '--force']
  // pnpm 12 ships as a native binary, which Node.js can't run as a script.
  const [command, args] = /\.[cm]?js$/.test(pnpmCli)
    ? [process.execPath, [pnpmCli, ...installArgs]]
    : [pnpmCli, installArgs]
  const result = spawnSync(command, args, {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`pnpm install exited with status ${result.status}`)
  }
} finally {
  writeFileSync(workspaceConfigPath, originalConfig)
}
