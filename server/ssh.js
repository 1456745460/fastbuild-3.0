import ssh2 from 'ssh2'

const { Client } = ssh2

function connectionError(error) {
  const message = error?.message || String(error)
  return new Error(message)
}

// 连接超时：默认 20s 对 GSSAPI/UseDNS 慢的服务器不够 —— 有服务器 SSH 握手固定要 10s
// 以上（服务端 GSSAPIAuthentication yes），10s 的测试超时正好踩在失败边缘。
export const CONNECT_TIMEOUT_MS = 45000
// 测试连接只需要拿到握手结果，比真实部署短一些，也足以覆盖 10s 级的服务端延迟。
export const TEST_CONNECT_TIMEOUT_MS = 30000

export function connectServer(config, { timeout = CONNECT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const client = new Client()
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      client.end()
      reject(connectionError(error))
    }
    // ssh2 的 Client 是 EventEmitter：ready 之后若再 emit 'error' 而没有监听器，
    // 会抛未捕获异常直接带走整个本地服务。这里保留常驻监听。
    client.on('error', (error) => {
      if (settled) return
      fail(error)
    })
    client.once('ready', () => {
      if (settled) return
      settled = true
      resolve(client)
    })
    try {
      client.connect({
        host: config.server_ip,
        port: Number(config.server_port) || 22,
        username: config.username,
        password: config.password,
        readyTimeout: timeout,
        keepaliveInterval: 15000,
      })
    } catch (error) {
      fail(error)
    }
  })
}

export function execRemote(client, command, { onLine, signal, timeoutMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('部署已停止'))
      return
    }
    client.exec(command, (error, stream) => {
      if (error) {
        reject(error)
        return
      }
      let stdout = ''
      let stderr = ''
      let pending = ''
      let stderrPending = ''
      let finished = false
      let timer = 0

      const flush = (force = false) => {
        if (!onLine) return
        const lines = pending.split('\n')
        pending = force ? '' : lines.pop() ?? ''
        for (const line of lines) {
          if (line.length) onLine(line.replace(/\r$/, ''))
        }
      }

      const cleanup = () => {
        if (timer) clearTimeout(timer)
        timer = 0
        signal?.removeEventListener('abort', abort)
      }

      const settle = (code, timedOut) => {
        if (finished) return
        finished = true
        cleanup()
        if (onLine) {
          flush(true)
          if (stderrPending) onLine(stderrPending.replace(/\r$/, ''))
        }
        resolve({ code: code ?? 0, stdout, stderr, timedOut })
      }

      const abort = () => {
        try {
          stream.close()
        } catch {
          /* 连接已关闭 */
        }
        if (finished) return
        finished = true
        cleanup()
        reject(new Error('部署已停止'))
      }
      signal?.addEventListener('abort', abort, { once: true })

      // 启动命令这类长驻进程不会自己结束：到点就断开输出并按成功处理。
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          try {
            stream.close()
          } catch {
            /* 已关闭 */
          }
          settle(0, true)
        }, timeoutMs)
      }

      stream.on('data', (chunk) => {
        const text = chunk.toString('utf8')
        stdout += text
        if (onLine) {
          pending += text
          flush()
        }
      })
      stream.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8')
        stderr += text
        if (onLine) {
          stderrPending += text
          const lines = stderrPending.split('\n')
          stderrPending = lines.pop() ?? ''
          for (const line of lines) if (line.length) onLine(line.replace(/\r$/, ''))
        }
      })
      stream.on('error', (streamError) => {
        if (finished) return
        finished = true
        cleanup()
        reject(streamError)
      })
      stream.on('close', (code) => settle(code, false))
    })
  })
}

export function uploadFile(sftp, localPath, remotePath, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('部署已停止'))
      return
    }
    const abort = () => {
      try {
        sftp.end()
      } catch {
        /* 已关闭 */
      }
      reject(new Error('部署已停止'))
    }
    signal?.addEventListener('abort', abort, { once: true })
    sftp.fastPut(
      localPath,
      remotePath,
      {
        concurrency: 16,
        chunkSize: 32768,
        step: (transferred, _chunk, total) => {
          if (signal?.aborted) return
          onProgress?.(transferred, Math.max(total || 0, 1))
        },
      },
      (error) => {
        signal?.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve()
      },
    )
  })
}

export function openSftp(client) {
  return new Promise((resolve, reject) => {
    client.sftp((error, sftp) => {
      if (error) reject(error)
      else resolve(sftp)
    })
  })
}

export function sftpReaddir(sftp, directory) {
  return new Promise((resolve, reject) => {
    sftp.readdir(directory, (error, entries) => {
      if (error) reject(error)
      else resolve(entries)
    })
  })
}

export function closeQuietly(target) {
  try {
    target?.end?.()
  } catch {
    /* 忽略关闭失败 */
  }
}
