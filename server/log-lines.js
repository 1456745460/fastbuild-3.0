// 分别处理 stdout / stderr，避免跨块的中文乱码和无换行输出无限占用内存。
export function readLogLines(stream, onLine) {
  const maxLength = 16 * 1024
  let pending = ''
  stream.setEncoding('utf8')
  stream.on('data', (text) => {
    const lines = (pending + text).split('\n')
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i]
      while (line.length > maxLength) {
        // UTF-16 代理对必须一起输出。
        const last = line.charCodeAt(maxLength - 1)
        const end = last >= 0xd800 && last <= 0xdbff ? maxLength - 1 : maxLength
        onLine(line.slice(0, end))
        line = line.slice(end)
      }
      if (i === lines.length - 1) pending = line
      else onLine(line.replace(/\r$/, ''))
    }
  })
  return () => {
    if (pending) onLine(pending.replace(/\r$/, ''))
    pending = ''
  }
}
