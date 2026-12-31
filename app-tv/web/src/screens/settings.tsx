import type { App } from '../app'
import { VERSION } from '../app'
import type { Job } from '../job'
import type { Key } from '../key'
import { Buttons } from '../parts/buttons'
import { Screen } from '../screen'
import { Face, Icon } from '../ui/draw'
import { aim } from '../ui/pointer'
import { rem } from '../ui/stage'
import './settings.css'

/** « Auto », « Clair », « Sombre »: what is kept, what is written */
const LOOKS = [['', 'Auto'], ['clair', 'Clair'], ['sombre', 'Sombre']]

/** The appearance, the account */
export class Settings extends Screen {
  private below = false
  private at: number
  private leaving?: Job
  private buttons = new Buttons((id) => (id === 'out' ? this.signOut() : this.app.host.toAddress?.()), 20)

  constructor(app: App) {
    super(app)
    this.at = Math.max(0, LOOKS.map(([look]) => look).indexOf(app.look))
    this.buttons.show([
      ...(app.host.toAddress ? [{ id: 'address', label: 'Changer d’adresse', pad: 34 }] : []),
      { id: 'out', label: 'Se déconnecter', icon: 'Out' as const, pad: 34, red: true },
    ])
  }

  get spoken() {
    const [look, name] = LOOKS[this.at]
    return this.below ? this.buttons.spoken : `Apparence, ${name}${look === this.app.look ? ', choisi' : ''}`
  }

  private signOut() {
    if (this.leaving && !this.leaving.over) return
    this.leaving = this.scope.run(async (job) => {
      await job.of(this.api.signOut())
      this.app.signedOut()
    })
  }

  press(key: Key): boolean {
    if (this.below) {
      if (this.buttons.press(key)) return true
      if (key === 'Up') this.below = false
      else return key === 'Right' || key === 'Down'
      return true
    }
    if (key === 'Left' && this.at > 0) this.at--
    else if (key === 'Right') this.at = Math.min(this.at + 1, LOOKS.length - 1)
    else if (key === 'Down') this.below = true
    else if (key === 'Ok') this.app.wear(LOOKS[this.at][0])
    else return false
    return true
  }

  draw(here: boolean) {
    const { app, at, below } = this
    return [
      <div class="big" style={{ left: '1.82rem', top: '.84rem' }}>Réglages</div>,
      <div class="settings-title" style={{ top: '2.14rem' }}>Apparence</div>,
      LOOKS.map(([look, name], i) => (
        <div key={name} class={here && !below && i === at ? 'look lit' : 'look'} style={{ left: rem(184 + i * 484) }} {...aim(() => { this.below = false; this.at = i })}>
          <div class="look-set">
            <svg viewBox="0 0 344 194">
              <Small look={look === 'sombre' ? 'dark' : 'light'} />
              {!look && <Small look="dark" half />}
            </svg>
            <i />
          </div>
          <div class="look-name">
            {look === app.look ? <b><Icon of="Check" size={20} width={3.6} /></b> : <s />}{name}
          </div>
        </div>
      )),
      <div class="settings-word" style={{ top: '6.2rem' }}>Auto : clair le jour, sombre le soir. Ce choix est propre à cette télévision.</div>,
      <div class="settings-title" style={{ top: '7.16rem' }}>Compte</div>,
      <div class="account">
        <Face initial={app.user.initial} size={76} text={36} x={34} y={28} />
        <div class="account-name line">{app.user.name}</div>
        <div class="account-host line">{location.host}</div>
        <div class="account-out">{this.buttons.draw(here && below, () => { this.below = true }, false)}</div>
      </div>,
      <div class="settings-word" style={{ top: '9.38rem' }}>Nexus pour la télévision · version {VERSION}</div>,
    ]
  }
}

/** A small television in the appearance it stands for (344 × 194); `half`: a part of it only */
const Small = ({ look, half }: { look: string; half?: boolean }) => (
  <g class={look} clip-path={half ? 'url(#half)' : undefined}>
    <defs>
      <linearGradient id={`${look}-up`} x1="0" y1="1" x2="0" y2="0"><stop class="bg" offset="0" /><stop class="bg" offset="1" stop-opacity="0" /></linearGradient>
      <linearGradient id={`${look}-aside`}><stop class="bg" offset="0" /><stop class="bg" offset="1" stop-opacity="0" /></linearGradient>
      {half && <clipPath id="half"><path d="M200 0H344V194H144Z" /></clipPath>}
    </defs>
    <rect class="bg" width="344" height="194" />
    <rect class="scene" x="96" width="248" height="118" />
    <rect fill={`url(#${look}-up)`} x="95" y="60" width="249" height="59" />
    <rect fill={`url(#${look}-aside)`} x="95" width="151" height="119" />
    <rect class="rail-of" x="14" y="42" width="18" height="110" rx="9" />
    <rect class="words" x="48" y="28" width="104" height="13" rx="6.5" />
    <rect class="words soft" x="48" y="50" width="76" height="7" rx="3.5" />
    <rect class="words soft" x="48" y="62" width="88" height="7" rx="3.5" />
    {['#c8553d', '#588b8b', '#f2c14e', '#5b7db1', '#8e6c8a', '#6a994e'].map((colour, i) => <rect fill={colour} x={48 + i * 50} y="112" width="40" height="60" rx="6" />)}
  </g>
)
