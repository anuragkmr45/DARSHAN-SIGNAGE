const { expect } = require('chai')
const sinon = require('sinon')
const { EventEmitter } = require('events')
const fs = require('fs'), path = require('path'), vm = require('vm'), ts = require('typescript')

describe('DisplayManager replacement kiosk placement', () => {
  const full = { x: 0, y: 0, width: 1920, height: 1080 }
  const work = { ...full, height: 1008 }
  function manager() {
    // Run the real class with isolated display/config ports, not Electron or a
    // user profile. This also resolves its dynamic imports without a build.
    const file = path.resolve(__dirname, '../../../src/main/services/display-manager.ts')
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true)
    const declaration = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'DisplayManager')
    const policy = require('../../../src/main/runtime-mode')
    const compiled = ts.transpileModule(declaration.getText(source), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
    const Type = vm.runInNewContext(compiled + '\nDisplayManager', { exports: {}, EventEmitter,
      randomUUID: require('crypto').randomUUID, getDisplayPreferenceStore: () => ({ get: () => ({ mode: 'PRIMARY', preferred_key: null }) }),
      getElectronScreen: () => ({ getDisplayMatching: () => ({ id: 42 }) }), isNativeWayland: () => false,
      logger: { warn: (error, message) => { throw new Error(message + ': ' + error.error?.message) } },
      require: name => name === '../runtime-mode.js' ? policy : name === '../../common/config.js'
        ? { getConfigManager: () => ({ getConfig: () => ({ runtime: { mode: 'production' } }) }) } : (() => { throw new Error(name) })(),
    })
    const instance = new Type()
    instance.profile.output = { key: 'platform:42', electron_id: '42', bounds_dip: full, work_area_dip: work }
    return instance
  }
  function windowAt(bounds) {
    const window = new EventEmitter()
    let current = { ...bounds }, fullscreen = true, kiosk = true
    Object.assign(window, { isDestroyed: () => false, getBounds: () => ({ ...current }),
      isFullScreen: () => fullscreen, isKiosk: () => kiosk,
      setFullScreen: sinon.spy(value => { fullscreen = value }), setKiosk: sinon.spy(value => { kiosk = value }),
      // Native geometry can remain clamped while stale fullscreen flags say
      // true; exiting that state is required before normal bounds apply.
      setBounds: sinon.spy(value => { if (!fullscreen && !kiosk) current = { ...value } }),
      showClamped: () => { current = { ...work }; window.emit('show') },
    })
    return window
  }
  it('applies full bounds and kiosk policy to a replacement window on the identical display profile', async () => {
    const display = manager(), first = windowAt(full), replacement = windowAt(work)
    display.attachWindow(first); await display.reconcileWindow()
    display.detachWindow(first)
    display.attachWindow(replacement); await display.reconcileWindow()
    expect(replacement.getBounds()).to.deep.equal(full)
    expect(replacement.setBounds.calledWith(full)).to.equal(true)
    expect(replacement.setFullScreen.calledWith(false)).to.equal(true)
    expect(replacement.setFullScreen.lastCall.args[0]).to.equal(true)
    expect(replacement.setKiosk.lastCall.args[0]).to.equal(true)
  })
  it('reasserts full kiosk placement after showing a window clamps it to the work area', async () => {
    const display = manager(), window = windowAt(full)
    display.attachWindow(window); await display.reconcileWindow()
    window.showClamped()
    await display.reconciliationPromise
    expect(window.getBounds()).to.deep.equal(full)
    expect(window.setFullScreen.lastCall.args[0]).to.equal(true)
    expect(window.setKiosk.lastCall.args[0]).to.equal(true)
  })
})

describe('DisplayManager output normalization', () => {
  const loadManager = () => require('../../../src/main/services/display-manager')

  it('reports bounds, backing pixels, and orientation from current dimensions', () => {
    const { toDisplayOutput } = loadManager()
    const output = toDisplayOutput(
      {
        id: 42,
        label: 'Lobby panel',
        bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
        workArea: { x: -1920, y: 0, width: 1920, height: 1040 },
        scaleFactor: 1.5,
        rotation: 90,
        displayFrequency: 60,
      },
      42
    )

    expect(output).to.include({
      key: 'platform:42',
      electron_id: '42',
      identity_confidence: 'PLATFORM',
      primary: true,
      orientation: 'LANDSCAPE',
      rotation_degrees: 90,
    })
    expect(output.bounds_dip).to.deep.equal({ x: -1920, y: 0, width: 1920, height: 1080 })
    expect(output.estimated_backing_px).to.deep.equal({ width: 2880, height: 1620 })
    expect(output.aspect.exact_key).to.equal('16:9')
  })

  it('marks indistinguishable output signatures as session-scoped and unsafe to pin', () => {
    const { toDisplayOutput } = loadManager()
    const output = toDisplayOutput(
      {
        id: 7,
        label: '',
        bounds: { x: 0, y: 0, width: 1200, height: 500 },
        workArea: { x: 0, y: 0, width: 1200, height: 500 },
        scaleFactor: 1,
        rotation: 0,
      },
      7,
      true
    )

    expect(output.key).to.equal('session:7')
    expect(output.identity_confidence).to.equal('SESSION')
    expect(output.aspect.exact_key).to.equal('12:5')
  })

  it('reports an unknown refresh rate when the platform returns zero', () => {
    const { toDisplayOutput } = loadManager()
    const output = toDisplayOutput(
      {
        id: 8,
        label: 'Virtual display',
        bounds: { x: 0, y: 0, width: 1280, height: 720 },
        workArea: { x: 0, y: 0, width: 1280, height: 720 },
        scaleFactor: 1,
        rotation: 0,
        displayFrequency: 0,
      },
      8
    )

    expect(output.refresh_rate_hz).to.equal(null)
  })
})
