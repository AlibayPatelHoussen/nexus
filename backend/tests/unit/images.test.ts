import { acceptPoster, isAllowed, proxied, signedImage, urlVersion } from '../../src/services/images'
import { isPrivateAddress } from '../../src/utils/netGuard'
import { safeType } from '../../src/services/iptvProxy'

describe('image proxy', () => {
  it.each([
    ['https://image.tmdb.org/t/p/w500/x.jpg', true],
    ['https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.jpg', true],
    ['https://img.anilist.co/x.jpg', true],
    ['https://uploads.mangadex.org/covers/abc/file.jpg', true],
    ['https://evil.example.com/x.jpg', false],
    ['file:///etc/passwd', false],
    ['http://169.254.169.254/latest/meta-data', false],
  ])('%s allowed: %s', (url, ok) => {
    expect(isAllowed(url)).toBe(ok)
  })

  it('rewrites remote artwork to the proxy, keeps local/data URIs', () => {
    const url = 'https://s4.anilist.co/file/x.jpg'
    expect(proxied('media', 'id1', 'poster', url)).toBe(`/api/images/media/id1/poster?v=${urlVersion(url)}`)
    expect(proxied('episode', 'e1', 'thumb', url)).toBe(`/api/images/episode/e1?v=${urlVersion(url)}`)
    expect(proxied('media', 'id1', 'poster', 'data:image/png;base64,xx')).toBe('data:image/png;base64,xx')
    expect(proxied('media', 'id1', 'poster', null)).toBeNull()
  })

  it('version changes when the source URL changes', () => {
    expect(urlVersion('https://a/1.jpg')).not.toBe(urlVersion('https://a/2.jpg'))
  })

  it('keeps only posters the server signed or of an allowed image host (no open proxy)', () => {
    const signed = signedImage('https://cdn.example/op.jpg')!
    expect(acceptPoster(signed)).toBe('https://cdn.example/op.jpg')
    expect(acceptPoster(signed.replace(/s=[^&]+/, 's=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'))).toBeNull()
    expect(acceptPoster('https://image.tmdb.org/t/p/w500/x.jpg')).toBe('https://image.tmdb.org/t/p/w500/x.jpg')
    expect(acceptPoster('http://169.254.169.254/latest/meta-data')).toBeNull()
    expect(acceptPoster('https://evil.example/x.jpg')).toBeNull()
    expect(acceptPoster(42)).toBeNull()
  })
})

describe('local addresses (utils/netGuard)', () => {
  it.each([
    ['127.0.0.1', true], ['10.1.2.3', true], ['192.168.1.10', true], ['172.20.0.1', true], ['169.254.169.254', true],
    ['100.64.0.1', true], ['0.0.0.0', true], ['::1', true], ['::', true], ['fd00::1', true], ['fe80::1', true],
    ['::ffff:127.0.0.1', true], ['::ffff:7f00:1', true], ['[::ffff:7f00:1]', true], ['::127.0.0.1', true],
    ['64:ff9b::7f00:1', true], ['::ffff:a9fe:a9fe', true],
    ['8.8.8.8', false], ['1.1.1.1', false], ['2606:4700:4700::1111', false], ['::ffff:8.8.8.8', false], ['64:ff9b::808:808', false],
  ])('%s private: %s', (ip, yes) => {
    expect(isPrivateAddress(ip)).toBe(yes)
  })
})

describe('IPTV relay types', () => {
  it('never passes on a type a browser would run as a page', () => {
    expect(safeType('text/html', '/seg.ts')).toBe('video/mp2t')
    expect(safeType('image/svg+xml', '/x')).toBe('video/mp2t')
    expect(safeType('application/xhtml+xml', '/k.key')).toBe('application/octet-stream')
    expect(safeType('video/MP2T', '/a.ts')).toBe('video/mp2t')
    expect(safeType('audio/aac', '/a.aac')).toBe('audio/aac')
    expect(safeType(null, '/init.mp4')).toBe('video/mp4')
    expect(safeType('text/plain', '/subs.vtt')).toBe('text/vtt; charset=utf-8')
  })
})
