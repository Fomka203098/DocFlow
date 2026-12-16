const { spawn } = require('node:child_process')

function runShell(command, cwd, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/bash', ['-c', command], {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = '',
      truncated = false,
      timedOut = false
    const kill = () => {
      if (child.pid)
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {}
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, 120000)
    signal.addEventListener('abort', kill, { once: true })
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', (data) => {
        if (output.length + data.length > 16000) truncated = true
        output += data.slice(0, 16000 - output.length)
      })
    }
    child.once('error', reject)
    child.once('close', (code, reason) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', kill)
      if (signal.aborted) reject(signal.reason)
      else resolve({ code, reason, timedOut, truncated, output })
    })
  })
}
module.exports = { runShell }
