const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
if (process.platform === 'win32') {
  const framework = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  const output = path.join(__dirname, '../dist/native/windows-cache-read-guard.exe')
  fs.mkdirSync(path.dirname(output), { recursive: true })
  execFileSync(path.join(framework, 'csc.exe'), ['/nologo', '/optimize+', '/target:exe', '/platform:anycpu',
    '/reference:' + path.join(framework, 'System.Web.Extensions.dll'), '/out:' + output,
    path.join(__dirname, 'native/windows-cache-read-guard.cs')], { stdio: 'inherit', windowsHide: true })
}
