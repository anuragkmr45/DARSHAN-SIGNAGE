/** Dispatch before loading ordinary player configuration, identity or services. */
import { app } from 'electron'
import * as fs from 'fs'
import { assertLivePrototypeMode, parseLivePrototypeArgument } from './live-prototype/config'
import { normalPlayerTestRoot, normalPlayerTestSessionDataPath } from './live-development-profile'

try {
  const prototypePath = parseLivePrototypeArgument(process.argv)
  if (prototypePath) {
    assertLivePrototypeMode(process.env['DARSHAN_RUNTIME_MODE'])
    void import('./live-prototype/application.js')
      .then(({ startLivePrototype }) => startLivePrototype(prototypePath))
      .catch(() => {
        console.error('Live prototype could not start; check its private configuration.')
        app.exit(1)
      })
  } else {
    const testRoot = normalPlayerTestRoot()
    if (testRoot) {
      const sessionData = normalPlayerTestSessionDataPath()
      if (sessionData) fs.mkdirSync(sessionData, { recursive: true, mode: 0o700 })
      app.setPath('userData', testRoot)
      if (sessionData) app.setPath('sessionData', sessionData)
    }
    // Synchronous load preserves registration of the ordinary ready handler.
    require('./application')
  }
} catch {
  console.error('Invalid isolated player launch; check the explicit private profile and runtime mode.')
  app.exit(1)
}
