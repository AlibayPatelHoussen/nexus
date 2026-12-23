import fs from 'fs'
import os from 'os'
import path from 'path'
import { query } from '../../src/config/database'
import { sendPush } from '../../src/services/push'
import { noticeMessage, sendDeployNotices } from '../../src/services/deployNotices'

jest.mock('../../src/config/database', () => ({ query: jest.fn() }))
jest.mock('../../src/services/push', () => ({ sendPush: jest.fn() }))

describe('deploy notices', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-notices-')), 'notices')
  beforeEach(() => {
    process.env.DEPLOY_NOTICES_FILE = file
    ;(query as jest.Mock).mockResolvedValue({ rows: [{ id: 'a' }] })
    ;(sendPush as jest.Mock).mockReset().mockResolvedValue(1)
  })
  afterAll(() => { delete process.env.DEPLOY_NOTICES_FILE })

  it('sends each line once, to the admins', async () => {
    expect(await sendDeployNotices()).toBe(0)
    fs.writeFileSync(file, 'kept\tlogs/local-changes/x\tdownloaders/scanmanga.py\ncrash\tabc1234\nnonsense\n')
    expect(await sendDeployNotices()).toBe(2)
    expect((sendPush as jest.Mock).mock.calls.map(([to, m]) => [to, m.title])).toEqual([
      [['a'], 'Fichier modifié remplacé'], [['a'], 'Mise à jour non installée']])
    expect(await sendDeployNotices()).toBe(0)
  })

  it('a failure to send keeps the lines for the next time', async () => {
    fs.writeFileSync(file, 'ci\tabc1234\n')
    ;(query as jest.Mock).mockRejectedValueOnce(new Error('database away'))
    await expect(sendDeployNotices()).rejects.toThrow('database away')
    expect(await sendDeployNotices()).toBe(1)
  })

  it('names the files, not all of them', () => {
    expect(noticeMessage('kept\tlogs/k\ta/1.py,a/2.py,3.py,4.py,5.py')?.body).toContain('1.py, 2.py, 3.py et 2 autres')
    expect(noticeMessage('')).toBeNull()
  })
})
