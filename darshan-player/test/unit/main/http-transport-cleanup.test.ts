const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

describe('Ordinary application HTTP pool shutdown', () => {
  function productionCleanup(flow, pop, calls) {
    const file = path.resolve(__dirname, '../../../src/main/application.ts')
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true)
    const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'cleanup')
    expect(declaration, 'actual ordinary cleanup must exist').not.to.equal(undefined)
    const modules = {
      './services/player-flow.js': { getPlayerFlow: () => flow },
      './services/pop-service.js': { getProofOfPlayService: () => pop },
      './services/cache/cache-manager.js': { getCacheManager: () => ({ cleanup: async () => { calls.push('cache') } }) },
      './services/power-manager.js': { getPowerManager: () => ({ cleanup: () => { calls.push('power') } }) },
      './services/network/http-client.js': {
        disposeHttpClient: () => { calls.push('http-dispose') },
        getHttpClient: () => { throw Error('Shutdown must not initialize a new HTTP client') },
      },
    }
    const compiled = ts.transpileModule(`${declaration.getText(source)}; cleanup`, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    return vm.runInNewContext(compiled, {
      require: name => { if (!modules[name]) throw Error('Unexpected cleanup dependency'); return modules[name] },
      getPlayerFlow: () => flow, getDisplayManager: () => ({ stop: () => { calls.push('display') } }),
      logger: { info() {}, error() {} }, lastReportedActiveSlots: new Map([['active-slot', {}]]), Map,
    })
  }

  it('joins ordinary shutdown work before disposing HTTP pools', async () => {
    const calls = []
    let arrived, release
    const waiting = new Promise(resolve => { arrived = resolve })
    const flow = { interruptLive: () => { calls.push('interrupt') }, stop: async () => { calls.push('flow-stop') } }
    const pop = { recordEnd: () => { calls.push('pop-end') }, cleanup: async () => { arrived(); await new Promise(resolve => { release = resolve }); calls.push('pop-joined') } }
    const cleanup = productionCleanup(flow, pop, calls)()
    await waiting
    expect(calls).not.to.include('http-dispose')
    release()
    await cleanup
    expect(calls[0]).to.equal('interrupt')
    expect(calls.indexOf('pop-joined')).to.be.lessThan(calls.indexOf('http-dispose'))
    expect(calls.at(-1)).to.equal('http-dispose')
  })

  it('still disposes HTTP pools if an earlier shutdown phase throws', async () => {
    const calls = []
    const flow = { interruptLive: () => { calls.push('interrupt') }, stop: async () => { throw Error('owned shutdown failure') } }
    await productionCleanup(flow, {}, calls)()
    expect(calls).to.deep.equal(['interrupt', 'http-dispose'])
  })

  it('disposes HTTP pools even when immediate Live interruption throws', async () => {
    const calls = []
    const flow = { interruptLive: () => { throw Error('owned interruption failure') } }
    await productionCleanup(flow, {}, calls)()
    expect(calls).to.deep.equal(['http-dispose'])
  })
})
