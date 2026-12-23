import { describe, expect, it } from 'vitest'
import { scanProblem } from './useLibraryScan'

const ok = { scanned: 4, kept: 0, unreachable: [], failed: [] }

describe('scanProblem', () => {
  it('says nothing when the scan did everything', () => {
    expect(scanProblem(ok)).toBeNull()
  })

  it('a library folder that is missing or empty: the disk', () => {
    expect(scanProblem({ ...ok, scanned: 0, kept: 12, unreachable: ['film'] })).toMatch(/introuvable ou vide.*disque est-il bien branché/)
  })

  it('titles kept although their files are not there: how many, and how to take them out', () => {
    expect(scanProblem({ ...ok, kept: 1 })).toMatch(/^1 titre est introuvable sur le disque et reste dans Nexus/)
    expect(scanProblem({ ...ok, kept: 5 })).toMatch(/^5 titres sont introuvables sur le disque et restent dans Nexus.*Nettoyer la bibliothèque/)
  })

  it('folders that could not be read are named, three at most', () => {
    expect(scanProblem({ ...ok, failed: ['/f/A'] })).toBe('Analyse terminée, mais 1 élément n’a pas pu être lu : /f/A')
    expect(scanProblem({ ...ok, failed: ['/f/A', '/f/B', '/f/C', '/f/D'] })).toBe('Analyse terminée, mais 4 éléments n’ont pas pu être lus : /f/A, /f/B, /f/C…')
  })
})
