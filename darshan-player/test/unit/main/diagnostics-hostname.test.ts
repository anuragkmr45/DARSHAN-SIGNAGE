const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

describe('Pairing diagnostics hostname IPC', () => {
  it('preserves the machine hostname in the actual registered response even when the backend is unreachable', async () => {
    // Evaluate the production handler without importing Electron application
    // startup, touching a device profile, or duplicating its response mapping.
    const file = path.resolve(__dirname, '../../../src/main/application.ts')
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true)
    let callback
    const visit = node => {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'ipcMain.handle' &&
        ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'get-diagnostics') callback = node.arguments[1]
      ts.forEachChild(node, visit)
    }
    visit(source)
    expect(callback, 'production get-diagnostics handler must exist').not.to.equal(undefined)
    const hostname = 'LAPTOP-OWNED-FIXTURE'
    const modules = {
      './services/pairing-service.js': { getPairingService: () => ({ getDeviceId: () => undefined,
        runDiagnostics: async () => ({ hostname, ipAddresses: ['192.0.2.11'], dnsResolution: false, apiReachable: false, apiError: 'https://user:secret@private.invalid' }) }) },
      './services/snapshot-manager.js': { getSnapshotManager: () => ({ getCurrentPlaylist: () => undefined }) },
      './services/network/request-queue.js': { getRequestQueue: () => ({ getSize: () => 0 }) },
      './services/player-flow.js': { getPlayerFlow: () => ({ getState: () => 'HARD_RECOVERY', getStatus: () => ({ mode: 'empty' }) }) },
    }
    const compiled = ts.transpileModule(`const handler = ${callback.getText(source)}; handler`, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const handler = vm.runInNewContext(compiled, {
      require: name => { if (!modules[name]) throw new Error(`Unexpected diagnostics dependency: ${name}`); return modules[name] },
      config: { getConfig: () => ({ runtime: { mode: 'qa' } }) }, app: { getVersion: () => '1.0.0' }, process: { uptime: () => 5 },
    })
    const response = await handler()
    expect(response.hostname).to.equal(hostname)
    expect(response.apiReachable).to.equal(false)
    expect(response.apiError).to.equal('REQUEST_FAILED')
    expect(Number.isFinite(Date.parse(response.sampledAt))).to.equal(true)
  })
})
