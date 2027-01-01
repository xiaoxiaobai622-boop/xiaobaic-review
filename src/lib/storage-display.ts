export function formatStorage(value: string | number | bigint) {
  const bytes = Number(value)
  if (bytes < 1024) return bytes + ' B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return Number((bytes / 1024 ** unit).toFixed(2)) + ' ' + units[unit]
}

export function planName(plan?: string) {
  return plan === 'CREATOR' ? '创作者版' : plan === 'ENTERPRISE' ? '企业版' : '免费版'
}
