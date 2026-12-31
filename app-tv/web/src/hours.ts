export const nowSeconds = () => Math.floor(Date.now() / 1000)

const two = (n: number) => (n < 10 ? `0${n}` : `${n}`)

/** A length: « 1:02:33 » */
export function stamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const rest = two(s % 60)
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${rest}` : `${Math.floor(s / 60)}:${rest}`
}

/** The time of day at a moment (seconds since 1970): « 20:55 » */
export function hourAt(seconds: number): string {
  const then = new Date(seconds * 1000)
  return `${then.getHours()}:${two(then.getMinutes())}`
}
