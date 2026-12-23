import { logLine } from '../../src/utils/logger'

const at = { level: 'error', timestamp: '2026-12-23 10:00:00' }

describe('log lines', () => {
  it('the error given with a message is written with it (stack included)', () => {
    const err = new Error('disk gone')
    const line = logLine({ ...at, message: 'Library scan failed', err })
    expect(line).toMatch(/^2026-12-23 10:00:00 \[error\]: Library scan failed — Error: disk gone\n\s+at /)
    expect(logLine({ ...at, message: 'Unhandled rejection', err: 'a text' })).toBe('2026-12-23 10:00:00 [error]: Unhandled rejection — a text')
    expect(logLine({ ...at, message: 'Alone' })).toBe('2026-12-23 10:00:00 [error]: Alone')
  })

  it('an error’s stack replaces its message', () => {
    expect(logLine({ ...at, message: 'short', stack: 'Error: short\n    at x' })).toBe('2026-12-23 10:00:00 [error]: Error: short\n    at x')
  })

  it('the tokens of media addresses are never written', () => {
    const line = logLine({
      ...at, message: '"GET /api/files/stream?path=%2Fa.mkv&token=eyJh.bGci.OiJI HTTP/1.1" 206',
      err: new Error('Command failed: ffprobe http://127.0.0.1:3001/api/iptv/play/TF1.fr/0/index.m3u8?token=eyJh.bGci.OiJI\nServer returned 404'),
    })
    expect(line).not.toContain('eyJh')
    expect(line).toContain('path=%2Fa.mkv&token=[REDACTED] HTTP/1.1" 206')
    expect(line).toContain('index.m3u8?token=[REDACTED]\nServer returned 404')
  })
})
