jest.mock('../../src/config/database', () => ({ query: jest.fn() }))
import { measuredInterfaces } from '../../src/services/system'

const nic = (iface: string, o: Partial<{ ip4: string; internal: boolean; virtual: boolean; operstate: string; default: boolean }> = {}) =>
  ({ iface, ip4: '', internal: false, virtual: false, operstate: 'up', default: false, ...o })

describe('measuredInterfaces (Aperçu › Réseau)', () => {
  it('counts the network cards, not the VPN / bridge / Docker interfaces the same bytes go through', () => {
    const r = measuredInterfaces([
      nic('lo', { ip4: '127.0.0.1', internal: true }),
      nic('enp3s0', { ip4: '192.168.1.20' }),
      nic('docker0', { ip4: '172.17.0.1', virtual: true }),
      nic('wg0', { ip4: '10.0.0.2', virtual: true, default: true }),
    ])
    expect(r.measured).toEqual(['enp3s0'])
    expect(r.main?.iface).toBe('wg0')
  })

  it('adds wired and Wi-Fi together; a card that is down is left out', () => {
    expect(measuredInterfaces([nic('enp3s0', { default: true }), nic('wlp2s0'), nic('enp4s0', { operstate: 'down' })]).measured)
      .toEqual(['enp3s0', 'wlp2s0'])
  })

  it('without a card of its own (a container): the interface of the default route', () => {
    const r = measuredInterfaces([nic('lo', { internal: true }), nic('eth0', { ip4: '192.0.2.2', virtual: true, default: true })])
    expect(r.measured).toEqual(['eth0'])
    expect(r.main?.ip4).toBe('192.0.2.2')
  })

  it('nothing at all: nothing measured, offline', () => {
    expect(measuredInterfaces([nic('lo', { internal: true })])).toEqual({ measured: [], main: undefined })
  })
})
