/**
 * 唯一 id。
 *
 * 为什么要自己发 id：条目要在两台机器之间导出/导入，导入时不能靠
 * 「现有最大 id + 1」那种自增 —— 两份库合并会撞号。时间戳 + 随机 + 进程内
 * 计数器三段拼起来，同一毫秒内也不会撞。
 */
let counter = 0

export function newId(prefix = 'i', random = Math.random, now = Date.now) {
  counter = (counter + 1) % 0xffff
  const rand = Math.floor(random() * 0x1000000).toString(36).padStart(5, '0')
  const time = now().toString(36)
  return `${prefix}_${time}${rand}${counter.toString(36)}`
}
