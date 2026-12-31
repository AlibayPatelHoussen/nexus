import { redraw } from './ui/redraw'

/**
 * Something that goes on while the viewer does something else: a question to Nexus, a wait. Once cancelled nothing
 * after the `of` or the `wait` it stands at is done.
 */
export class Job {
  over = false

  cancel() { this.over = true }

  /** What was asked, if it is still wanted when it comes */
  of<T>(asked: Promise<T>): Promise<T> {
    return new Promise((go) => { void asked.then((said) => { if (!this.over) go(said) }) })
  }

  wait(ms: number): Promise<void> {
    return new Promise((go) => {
      setTimeout(() => {
        if (this.over) return
        redraw()
        go()
      }, ms)
    })
  }
}

/** The jobs of a page: they end with it */
export class Scope {
  private jobs: Job[] = []

  run(work: (job: Job) => Promise<void>): Job {
    const job = new Job()
    this.jobs = this.jobs.filter((one) => !one.over)
    this.jobs.push(job)
    const done = () => {
      job.over = true
      redraw()
    }
    work(job).then(done, (error: unknown) => {
      done()
      setTimeout(() => { throw error }) // (told to Nexus: trouble.ts)
    })
    return job
  }

  cancel() {
    for (const job of this.jobs) job.cancel()
    this.jobs = []
  }
}
