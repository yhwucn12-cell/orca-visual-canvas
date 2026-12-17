import { pathToFileURL, fileURLToPath } from 'node:url'
import path from 'node:path'
export const packageRoot =
  process.env.VC_TEST_ROOT || fileURLToPath(new URL('..', import.meta.url))
export const loadPackage = (file) => import(pathToFileURL(path.join(packageRoot, file)))
