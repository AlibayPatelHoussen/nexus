/** What stays on the television, next to what the ordinary pages of Nexus keep there */
const memory: Record<string, string> = {}

function read(name: string): string {
  try { return localStorage.getItem(`nexus-tele-${name}`) || '' } catch { return memory[name] || '' }
}

function write(name: string, value: string) {
  try {
    if (value) localStorage.setItem(`nexus-tele-${name}`, value)
    else localStorage.removeItem(`nexus-tele-${name}`)
  } catch { memory[name] = value } // (a browser that keeps nothing)
}

export const kept = {
  /** Who this television is: read by the Api only */
  get refresh() { return read('session') },
  set refresh(token: string) { write('session', token) },
  /** « clair », « sombre », else by the hour */
  get look() { return read('look') },
  set look(look: string) { write('look', look) },
  /** The sound tracks of a file could not be told apart on this television: Nexus is told to choose for it */
  get oneSound() { return read('one-sound') === '1' },
  set oneSound(so: boolean) { write('one-sound', so ? '1' : '') },
}
