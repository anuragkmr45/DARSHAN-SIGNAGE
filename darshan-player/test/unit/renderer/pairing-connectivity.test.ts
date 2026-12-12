const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript')

function fixture() {
  const file = path.resolve(__dirname, '../../../src/renderer/pairing.ts')
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const cls = source.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'PairingScreen')
  const context = { console }
  vm.createContext(context)
  vm.runInContext(ts.transpileModule(cls.getText(source) + '\nglobalThis.C = PairingScreen;', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText, context)
  const classes = new Set(), banner = {
    textContent: '', classList: { add: value => classes.add(value), remove: value => classes.delete(value) },
  }
  const instance = Object.create(context.C.prototype)
  instance.connectivityBanner = banner
  return { banner, render(status) { instance.renderConnectivity(status); return classes.has('hidden') } }
}

const offline = (changes = {}) => ({
  state: 'OFFLINE_USING_LAST_VALID_PAIRING', online: false, backendAvailable: false,
  mode: 'default', offlineDefaultAllowed: true, securityLock: { locked: true },
  error: 'Backend validation is required before playback can continue.', ...changes,
})

describe('Disconnected public display connectivity with actual pairing renderer', () => {
  it('hides the ordinary lock banner over an authorized offline default without changing status or its lock', () => {
    const f = fixture(), status = offline(), before = JSON.stringify(status)
    assert.equal(f.render(status), true)
    assert.equal(JSON.stringify(status), before)
    assert.equal(status.securityLock.locked, true)
  })

  it('uses the quiet default presentation during paired disconnection and soft recovery', () => {
    for (const state of ['PAIRED_RUNTIME', 'SOFT_RECOVERY']) assert.equal(fixture().render(offline({ state })), true)
  })

  it('hides disconnected text over the genuine branded empty selection and guarded empty standby', () => {
    assert.equal(fixture().render(offline({ mode: 'empty', offlineDefaultAllowed: false, securityLock: { locked: false } })), true)
    assert.equal(fixture().render(offline({ mode: 'offline', offlineDefaultAllowed: false })), true)
  })

  it('keeps the banner when a default or offline mode has no explicit default authorization or empty standby', () => {
    for (const status of [offline({ offlineDefaultAllowed: false }), offline({ mode: 'offline', offlineDefaultAllowed: false, securityLock: { locked: false } })]) {
      const f = fixture()
      assert.equal(f.render(status), false)
      assert.match(f.banner.textContent, /Backend validation/)
    }
  })

  it('preserves scheduled and Live connectivity presentation, including locked or fallback states', () => {
    for (const mode of ['content', 'live']) for (const locked of [false, true]) {
      const f = fixture()
      assert.equal(f.render(offline({ mode, securityLock: { locked }, live: { phase: 'FALLBACK', fallbackReady: true } })), false)
      assert.match(f.banner.textContent, /Backend validation/)
    }
  })

  it('keeps startup and identity validation messages even when stale default flags remain', () => {
    for (const state of ['BOOT', 'BOOTSTRAP_AUTH', 'TIME_SYNC_WAITING', 'LOCAL_IDENTITY_PRESENT']) {
      const f = fixture()
      assert.equal(f.render(offline({ state })), false)
      assert.match(f.banner.textContent, /Backend validation/)
    }
  })

  it('requires a measured disconnected status rather than just a stale offline lifecycle', () => {
    assert.equal(fixture().render(offline({ online: true, backendAvailable: true })), false)
  })

  it('restores the existing connectivity banner when the accepted default presentation is withdrawn', () => {
    const f = fixture()
    assert.equal(f.render(offline()), true)
    assert.equal(f.render(offline({ offlineDefaultAllowed: false })), false)
    assert.match(f.banner.textContent, /Backend validation/)
  })
})
