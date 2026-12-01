const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript')
const flush = () => new Promise(resolve => setImmediate(resolve))
function fixture() {
  const file = path.resolve(__dirname, '../../../src/renderer/pairing.ts')
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const cls = source.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'PairingScreen')
  const nodes = new Map(), pending = [], intervals = [], events = {}
  const context = { console, performance, document: { body: { dataset: {} }, getElementById(id) {
    if (!nodes.has(id)) nodes.set(id, { innerHTML: '', textContent: '', dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} })
    return nodes.get(id)
  } }, window: { setInterval: cb => { intervals.push(cb); return intervals.length }, clearInterval: id => { intervals[id - 1] = null },
    addEventListener: (name, cb) => { events[name] = cb }, darshan: { getDiagnostics: () => new Promise((resolve, reject) => pending.push({ resolve, reject })) } } }
  vm.createContext(context)
  vm.runInContext(ts.transpileModule(cls.getText(source) + '\nglobalThis.C = PairingScreen;', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context)
  for (const name of ['installViewportReporting','setupEventListeners','scheduleViewportReport','renderRecoveryState','renderConnectivity','renderSharedFields','renderDisplayInfo','startCountdowns']) context.C.prototype[name] = function() {}
  for (const name of ['bootstrap','populateDeviceInfo']) context.C.prototype[name] = async function() {}
  const instance = new context.C()
  return { instance, pending, intervals, events, nodes, list: nodes.get('diagnostics-list'), present(code) {
    instance.applyPresentation({ revision: pending.length, status: { state: 'PAIRING_PENDING', pairingCode: code, pairingRemainingMs: 300000 } })
  } }
}
describe('Pairing diagnostics recovery with actual renderer class', () => {
  it('measures again after startup failure and bounds overlapping periodic calls', async () => {
    const f = fixture(); f.intervals[0](); f.intervals[0](); assert.equal(f.pending.length, 1)
    f.pending[0].resolve({ apiReachable: false }); await flush(); assert.match(f.list.innerHTML, /Failed/)
    f.intervals[0](); f.pending[1].resolve({ apiReachable: true, sampledAt: '2026-12-01T00:00:00Z' }); await flush()
    assert.match(f.list.innerHTML, /API Reachable:[\s\S]*?<span>OK/); assert.match(f.list.innerHTML, /2026-12-01T00:00:00Z/)
  })
  it('drops an obsolete success and performs one joined recovery measurement', async () => {
    const f = fixture(); f.present('NEWOTP'); f.present('NEXTOT'); assert.equal(f.pending.length, 1)
    f.pending[0].resolve({ apiReachable: true }); await flush(); assert.equal(f.list.innerHTML, ''); assert.equal(f.pending.length, 2)
    f.pending[1].resolve({ apiReachable: false }); await flush(); assert.match(f.list.innerHTML, /Failed/)
  })
  it('drops obsolete errors and recovers after a rejected IPC call', async () => {
    const f = fixture(); f.present('NEWOTP'); f.pending[0].reject(new Error('private detail')); await flush()
    assert.equal(f.list.innerHTML, ''); f.pending[1].reject(new Error('private detail')); await flush()
    assert.match(f.list.innerHTML, /retrying automatically/); assert.doesNotMatch(f.list.innerHTML, /private detail/)
    f.intervals[0](); f.pending[2].resolve({ apiReachable: true }); await flush(); assert.match(f.list.innerHTML, /<span>OK/)
  })
  it('does not publish or schedule another measurement after disposal', async () => {
    const f = fixture(); f.present('NEWOTP'); f.events.beforeunload(); f.pending[0].resolve({ apiReachable: true }); await flush()
    assert.equal(f.list.innerHTML, ''); assert.equal(f.pending.length, 1); assert.equal(f.intervals[0], null)
  })
  it('escapes all diagnostic values before rendering', async () => {
    const f = fixture(); f.pending[0].resolve({ hostname: '<img onerror=bad>', apiReachable: false, apiError: '<secret>' }); await flush()
    assert.doesNotMatch(f.list.innerHTML, /<img|<secret>/); assert.match(f.list.innerHTML, /&lt;img/)
  })
})
