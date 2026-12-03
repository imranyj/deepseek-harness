// Writes the package.json of the install directory that the runtime image ships.
//
// usage: node packed-consumer.mjs <tarball directory> <install directory> <root package>...
//
// Every packed workspace tarball becomes an npm override, so the root packages and
// their whole dependency tree install from this checkout's build instead of the
// registry. Only the root packages are direct dependencies, which keeps packages
// outside their dependency tree out of the image.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [tarballDirectory, installDirectory, ...rootPackages] = process.argv.slice(2)
if (tarballDirectory === undefined || installDirectory === undefined || rootPackages.length === 0) {
  throw new Error('usage: packed-consumer.mjs <tarball directory> <install directory> <root package>...')
}

const packed = new Map()
for (const filename of readdirSync(tarballDirectory).filter(name => name.endsWith('.tgz')).sort()) {
  const tarball = resolve(tarballDirectory, filename)
  const manifest = JSON.parse(execFileSync('tar', ['-xOzf', tarball, 'package/package.json'], { encoding: 'utf8' }))
  packed.set(manifest.name, pathToFileURL(tarball).href)
}

for (const name of rootPackages) {
  if (!packed.has(name)) throw new Error(`${name} is not among the packed tarballs in ${tarballDirectory}`)
}

mkdirSync(installDirectory, { recursive: true })
writeFileSync(join(installDirectory, 'package.json'), `${JSON.stringify({
  name: 'dsh-container-install',
  version: '0.0.0',
  private: true,
  dependencies: Object.fromEntries(rootPackages.map(name => [name, packed.get(name)])),
  // Install scripts that the product needs: native builds and the node-pty helper mode fix.
  allowScripts: { '@deepseek-ai/dsh-subprocess-local': true, koffi: true, 'node-pty': true },
  overrides: Object.fromEntries([...packed].filter(([name]) => !rootPackages.includes(name))),
}, null, 2)}\n`)
console.log(`packed-consumer: ${String(rootPackages.length)} root package(s), ${String(packed.size)} packed tarball(s)`)
