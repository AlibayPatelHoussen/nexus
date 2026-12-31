import type { App } from '../app'
import { VERSION } from '../app'
import type { Job } from '../job'
import type { Key } from '../key'
import type { NewCode } from '../net/model'
import { Buttons } from '../parts/buttons'
import { Screen } from '../screen'
import { television } from '../television'
import { Logo } from '../ui/draw'
import { rem } from '../ui/stage'
import './connect.css'

/** The code to scan or to type on a phone already signed in */
export class Connect extends Screen {
  private code: NewCode | null = null
  private trouble = ''
  private asking?: Job
  private buttons = new Buttons(() => this.app.host.toAddress?.())

  constructor(app: App) {
    super(app)
    if (app.host.toAddress) this.buttons.show([{ id: 'address', label: 'Changer d’adresse', pad: 34 }])
  }

  get menu() { return false }
  get clock() { return null }
  get spoken() { return this.trouble || `Connecte cette télévision. Dans Nexus, sur ton téléphone : Réglages, Télévision, puis le code ${(this.code?.code ?? '').split('').join(' ')}` }
  press(key: Key) { return this.buttons.press(key) }

  enter() { this.ask() }
  hidden() { this.asking?.cancel() }
  shown() { this.ask() }

  private ask() {
    this.asking?.cancel()
    this.asking = this.scope.run(async (job) => {
      let lost = 0 // codes that came to nothing
      for (;;) {
        const { data, error } = await job.of(this.api.post<NewCode>('/api/auth/tv/code', { platform: 'web', name: television.name, model: television.model, app: VERSION, address: location.origin }))
        this.code = data
        this.trouble = error
        if (data) {
          const end = await this.waited(job, data)
          if (end === 'used') return
          if (end === 'again') continue
          this.code = null
          this.trouble = 'Ce code ne sert plus : un nouveau arrive dans un instant.'
        }
        // Later and later: asked in a loop, Nexus would end up refusing them all
        lost++
        await job.wait(Math.min(60, 10 * lost - 5) * 1000)
      }
    })
  }

  /** Until the code is used, refused, at the end of its time, or unknown to Nexus before that */
  private async waited(job: Job, code: NewCode): Promise<'used' | 'again' | 'lost'> {
    const since = Date.now()
    await job.wait(code.interval * 1000)
    for (;;) {
      const said = await job.of(this.api.poll(code.deviceCode))
      if (said?.status === 'ok') {
        this.app.start()
        this.app.say('Connecté')
        return 'used'
      }
      if (said?.status === 'refused') {
        this.app.say('Connexion refusée sur le téléphone')
        return 'again'
      }
      if (said?.status === 'expired') return Date.now() - since >= (code.expiresIn - 10) * 1000 ? 'again' : 'lost'
      await job.wait(said ? code.interval * 1000 : 5000)
    }
  }

  draw(here: boolean) {
    const { code, trouble } = this
    return (
      <div class="connect">
        <Logo size={80} x={160} y={112} />
        <div class="connect-name">Nexus</div>
        <h1>Connecte cette télévision</h1>
        <p>Scanne le code avec ton téléphone, ou ouvre Nexus et va dans<br /><b>Réglages › Télévision</b>, puis saisis :</p>
        {code && code.code.split('').map((letter, i) => <div class="connect-tile" style={{ left: rem(160 + i * 124 + (i > 2 ? 38 : 0)) }}>{letter}</div>)}
        {code && <div class="connect-dash" />}
        {code?.qr && <img src={`data:image/png;base64,${code.qr}`} alt="QR code de connexion" />}
        <div class="connect-trouble lines">{trouble}</div>
        <div class="connect-hint">Rien à taper sur la télécommande : ton mot de passe reste sur ton téléphone.<br />Le code change toutes les 10 minutes.</div>
        <div class="connect-host"><span>{(code?.page ?? location.host).replace(/^https?:\/\//, '').split('/')[0]}</span>{this.buttons.draw(here, () => {})}</div>
      </div>
    )
  }
}
