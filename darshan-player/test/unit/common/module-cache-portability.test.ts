const { expect } = require('chai')
const { normalizeModulePath, isPlayerSourceModulePath } = require('../../helpers/module-paths.cjs')

describe('Fixture runtime module cache isolation across platforms', () => {
  it('removes original Windows cache keys while retaining dependencies and supports differently named source checkouts', () => {
    const service = String.raw`C:\QA source\player-candidate\src\main\services\pairing-service.ts`
    const common = String.raw`C:\QA source\player-candidate\src\common\config.ts`
    const dependency = String.raw`C:\QA source\player-candidate\node_modules\library\src\main\services\index.js`
    const cache = { [service]: { oldFixture: true }, [common]: { oldFixture: true }, [dependency]: { dependency: true } }
    for (const key of Object.keys(cache)) {
      const normalized = normalizeModulePath(key)
      if (isPlayerSourceModulePath(key, String.raw`C:\QA source\player-candidate\src`) &&
        (normalized.includes('/src/main/services/') || normalized.includes('/src/common/'))) delete cache[key]
    }
    expect(Object.keys(cache)).to.deep.equal([dependency])
    expect(isPlayerSourceModulePath('/qa/player-candidate/src/common/config.ts', '/qa/player-candidate/src')).to.equal(true)
    expect(isPlayerSourceModulePath('/qa/player-candidate/src-extra/common/config.ts', '/qa/player-candidate/src')).to.equal(false)
  })
})
