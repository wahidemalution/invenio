import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pages } from '../src/data.js'

import { devices, devicePath } from '../src/devices.js'

const routes = ['/login', ...pages.map(([, path]) => path), ...devices.map(device => devicePath(device.id))]
await Promise.all(routes.map(async route => {
  const folder = join('dist', route.slice(1))
  await mkdir(folder, { recursive: true })
  await copyFile('dist/index.html', join(folder, 'index.html'))
}))
