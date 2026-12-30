// 日志回放和界面共用同一容量，防止极长行或后台积压撑满内存。
const MAX_LINES = 2000
const MAX_CHARS = 1024 * 1024

export class LogBuffer {
  constructor(textOf) {
    this.textOf = textOf
    this.items = []
    this.chars = 0
  }

  push(item) {
    this.items.push(item)
    this.chars += this.textOf(item).length
    while (this.items.length > MAX_LINES || this.chars > MAX_CHARS) {
      this.chars -= this.textOf(this.items.shift()).length
    }
  }
}
