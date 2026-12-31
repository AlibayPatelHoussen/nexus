import { expect, it } from 'vitest'
import { Scope } from '../src/job'

const soon = () => new Promise((go) => setTimeout(go, 20))

it('does nothing more once it is cancelled', async () => {
  const done: string[] = []
  const scope = new Scope()
  const one = scope.run(async (job) => {
    done.push('asked')
    done.push(await job.of(Promise.resolve('came')))
    await job.wait(5)
    done.push('waited')
  })
  const other = scope.run(async (job) => {
    await job.of(Promise.resolve())
    done.push('never')
  })
  other.cancel()
  await soon()
  expect(done).toEqual(['asked', 'came', 'waited'])
  expect(one.over).toBe(true)

  const last = scope.run(async (job) => {
    await job.wait(5)
    done.push('never')
  })
  scope.cancel()
  await soon()
  expect(last.over).toBe(true)
  expect(done).toHaveLength(3)
})
