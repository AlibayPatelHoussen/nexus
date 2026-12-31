import type { App } from '../app'
import type { Key } from '../key'
import { Notice } from '../parts/notice'
import { Screen } from '../screen'
import { Logo } from '../ui/draw'
import './opening.css'

/** While Nexus is asked what to show; or why it could not be (`trouble`) */
export class Opening extends Screen {
  private notice = new Notice((id) => (id === 'other' ? this.app.host.toAddress?.() : this.app.start()), 960)

  constructor(app: App, trouble = '') {
    super(app)
    if (trouble) this.notice.show('Nexus ne répond pas', trouble, 'Réessayer', app.host.toAddress ? 'Changer d’adresse' : '')
  }

  get menu() { return false }
  get clock() { return null }
  get spoken() { return this.notice.shown ? this.notice.spoken : 'Nexus' }
  press(key: Key) { return this.notice.press(key) }

  draw(here: boolean) {
    return this.notice.shown ? this.notice.draw(here) : [<Logo size={180} x={870} y={450} />, <div class="opening-word">Connexion à Nexus…</div>]
  }
}
