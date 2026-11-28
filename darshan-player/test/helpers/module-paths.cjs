const path = require('path')

function normalizeModulePath(value) { return value.replace(/\\/g, '/') }
function isPlayerSourceModulePath(value, sourceRoot = path.resolve(__dirname, '../../src')) {
  const candidate = normalizeModulePath(value)
  const root = normalizeModulePath(sourceRoot).replace(/\/$/, '')
  return candidate.startsWith(root + '/')
}
module.exports = { normalizeModulePath, isPlayerSourceModulePath }
