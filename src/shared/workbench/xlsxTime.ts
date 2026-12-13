export const xlsxTimePattern = /^(?:[01]?\d|2[0-3]):[0-5]\d$/
export const xlsxTimeFormat = 'h:mm'
export const isXlsxTimeFormat = (code?: string) => code === xlsxTimeFormat || code === 'hh:mm'

/** Convert the explicitly supplied integer minute in a single division. */
export function xlsxTimeSerial(time: string): number {
  const [hour, minute] = time.split(':').map(Number)
  return (hour * 60 + minute) / 1440
}

export function isXlsxTime(value: unknown): value is { time: string } {
  return value !== null && typeof value === 'object' && 'time' in value
}
