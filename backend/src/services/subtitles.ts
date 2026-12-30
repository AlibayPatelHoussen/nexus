import { execFile } from 'child_process'
import { promisify } from 'util'
import fs from 'fs'
import path from 'path'
import { FFMPEG, FFPROBE, type ProbeResult } from './transcode'
import { sharedRun, slotLimiter } from '../utils/slots'

const execFileAsync = promisify(execFile)

/**
 * Subtitles of a video for the player (« Sous-titres »): the text files next to it with its name
 * (« Film.fr.srt », « Film.fr.default.srt », Jellyfin's names) and the text tracks inside it
 * (MKV / MP4: subrip, ass, mov_text, webvtt), all sent as WebVTT. Picture subtitles (PGS, VobSub)
 * cannot be shown by a browser and are left out.
 */
export interface SubtitleTrack {
  /** « f:<file name> » (next to the video) or « e:<stream index> » (inside it) */
  id:      string
  label:   string
  /** ISO 639-1 when known (« fr ») */
  lang:    string | null
  /** Shown without asking: « .default » in its name, or flagged default / forced inside the file */
  default: boolean
  forced:  boolean
}

export const SIDE_EXTS = ['.srt', '.vtt', '.ass', '.ssa']
const TEXT_CODECS = ['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text']
/** Bigger than any real subtitle file: something else */
const MAX_SIDE_BYTES = 8 * 1024 * 1024

// ISO 639-2 (B and T) and names seen in file names → ISO 639-1
const LANGS: Record<string, string> = {
  fr: 'fr', fre: 'fr', fra: 'fr', french: 'fr', francais: 'fr', français: 'fr', vf: 'fr', vff: 'fr', vfq: 'fr', vostfr: 'fr',
  en: 'en', eng: 'en', english: 'en', anglais: 'en', vosta: 'en',
  es: 'es', spa: 'es', spanish: 'es', de: 'de', ger: 'de', deu: 'de', german: 'de', it: 'it', ita: 'it', italian: 'it',
  pt: 'pt', por: 'pt', ja: 'ja', jpn: 'ja', japanese: 'ja', ko: 'ko', kor: 'ko', zh: 'zh', chi: 'zh', zho: 'zh',
  ar: 'ar', ara: 'ar', ru: 'ru', rus: 'ru', nl: 'nl', dut: 'nl', nld: 'nl', pl: 'pl', pol: 'pl', tr: 'tr', tur: 'tr',
  sv: 'sv', swe: 'sv', da: 'da', dan: 'da', no: 'no', nor: 'no', fi: 'fi', fin: 'fi', el: 'el', gre: 'el', ell: 'el',
  he: 'he', heb: 'he', hi: 'hi', hin: 'hi', ro: 'ro', rum: 'ro', ron: 'ro', hu: 'hu', hun: 'hu', cs: 'cs', cze: 'cs', ces: 'cs',
  uk: 'uk', ukr: 'uk', vi: 'vi', vie: 'vi', th: 'th', tha: 'th', id: 'id', ind: 'id',
}
const FLAGS = new Set(['default', 'forced', 'sdh', 'cc', 'hi'])

export function langCode(raw: string | null | undefined): string | null {
  return raw ? LANGS[raw.trim().toLowerCase()] ?? null : null
}

/** The codes a language goes by, two letters then three (« ja », « jpn »): a television says the longer ones */
export function langCodes(code: string | null): string[] {
  return code ? [code, ...Object.keys(LANGS).filter((k) => k.length === 3 && !k.startsWith('vf') && LANGS[k] === code)] : []
}

/** The language a track inside a video says (ISO 639, two or three letters): any language, unlike a word in a file's name. */
export function tagLang(raw: string | null | undefined): string | null {
  const known = langCode(raw)
  if (known || !raw || !/^[a-z]{2,3}$/i.test(raw.trim())) return known
  const [code] = Intl.getCanonicalLocales(raw.trim())
  // (not said, several, none: not a language)
  return ['und', 'mul', 'zxx', 'mis'].includes(code) || !langName(code) ? null : code
}

/** « Français », « Anglais »… */
export function langName(code: string | null): string | null {
  if (!code) return null
  try {
    const name = new Intl.DisplayNames(['fr'], { type: 'language' }).of(code)
    return name && name !== code ? name[0].toUpperCase() + name.slice(1) : null
  } catch { return null }
}

function label(lang: string | null, extra: string[], fallback: string): string {
  const base = langName(lang) ?? fallback
  return extra.length ? `${base} (${extra.join(', ')})` : base
}

/** What a file name says after the video's name: « .fr.default.srt » → fr, default */
export function parseSidecarName(rest: string): { lang: string | null; default: boolean; forced: boolean; sdh: boolean; title: string | null } {
  const parts = rest.replace(/^\./, '').split('.').slice(0, -1)
  let lang: string | null = null
  const out = { default: false, forced: false, sdh: false }
  const title: string[] = []
  for (const p of parts) {
    const low = p.toLowerCase()
    if (FLAGS.has(low)) {
      if (low === 'default') out.default = true
      else if (low === 'forced') out.forced = true
      else out.sdh = true
    } else if (!lang && langCode(low)) lang = langCode(low)
    else if (p) title.push(p)
  }
  return { lang, ...out, title: title.join(' ') || null }
}

async function sidecarFiles(video: string): Promise<{ name: string; rest: string }[]> {
  const dir = path.dirname(video)
  const stem = path.basename(video, path.extname(video))
  const names = await fs.promises.readdir(dir).catch(() => [] as string[])
  return names
    .filter((n) => n.startsWith(`${stem}.`) && n !== path.basename(video) && SIDE_EXTS.includes(path.extname(n).toLowerCase()))
    .sort()
    .map((name) => ({ name, rest: name.slice(stem.length) }))
}

interface SubStream {
  index: number
  codec_type?: string
  codec_name?: string
  tags?: { language?: string; title?: string }
  disposition?: { default?: number; forced?: number; hearing_impaired?: number }
}

/** The text subtitle tracks inside a video, and the language of its (first) audio track */
interface Inside { subs: SubStream[]; audio: string | null }

const streamCache = new Map<string, Inside>()

async function textStreams(video: string): Promise<Inside> {
  const st = await fs.promises.stat(video)
  const key = `${video}|${st.size}|${st.mtimeMs}`
  const hit = streamCache.get(key)
  if (hit) return hit
  const inside: Inside = { subs: [], audio: null }
  try {
    const { stdout } = await execFileAsync(FFPROBE, [
      '-v', 'error',
      '-show_entries', 'stream=index,codec_type,codec_name:stream_tags=language,title:stream_disposition=default,forced,hearing_impaired',
      '-of', 'json', video,
    ], { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 })
    const streams = (JSON.parse(stdout) as { streams?: SubStream[] }).streams ?? []
    inside.subs = streams.filter((s) => s.codec_type === 'subtitle' && TEXT_CODECS.includes(s.codec_name ?? ''))
    inside.audio = tagLang(streams.find((s) => s.codec_type === 'audio')?.tags?.language)
  } catch { /* unreadable: no track inside */ }
  if (streamCache.size > 300) streamCache.delete(streamCache.keys().next().value as string)
  streamCache.set(key, inside)
  return inside
}

/** Every subtitle the player can show for this video: files next to it first, then those inside it. */
export async function listSubtitles(video: string): Promise<SubtitleTrack[]> {
  const out: SubtitleTrack[] = []
  for (const f of await sidecarFiles(video)) {
    const n = parseSidecarName(f.rest)
    const extra = [n.forced && 'forcés', n.sdh && 'malentendants', n.title].filter(Boolean) as string[]
    out.push({ id: `f:${f.name}`, label: label(n.lang, extra, 'Sous-titres'), lang: n.lang, default: n.default, forced: n.forced })
  }
  const inside = await textStreams(video)
  for (const s of inside.subs) {
    const lang = tagLang(s.tags?.language)
    const forced = s.disposition?.forced === 1
    const title = s.tags?.title?.trim()
    const extra = [forced && 'forcés', s.disposition?.hearing_impaired === 1 && 'malentendants',
      title && !/^(forced|forcés?|sdh|full|complets?)$/i.test(title) && title !== langName(lang) ? title : null].filter(Boolean) as string[]
    // A track « default » in a film already in French (MULTI release) is not shown by itself
    const shown = forced || (s.disposition?.default === 1 && inside.audio !== 'fr')
    out.push({ id: `e:${s.index}`, label: label(lang, extra, 'Sous-titres intégrés'), lang, default: shown, forced })
  }
  // Same label twice: numbered so the menu tells them apart
  const seen = new Map<string, number>()
  for (const t of out) seen.set(t.label, (seen.get(t.label) ?? 0) + 1)
  const n = new Map<string, number>()
  for (const t of out) {
    if ((seen.get(t.label) ?? 0) < 2) continue
    const i = (n.get(t.label) ?? 0) + 1
    n.set(t.label, i)
    t.label = `${t.label} ${i}`
  }
  return out
}

/** Text of a subtitle file: UTF-8 when it is, else Windows-1252 (most French .srt files) */
export function decodeText(buf: Buffer): string {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    text = new TextDecoder('windows-1252').decode(buf)
  }
  return text.replace(/^\uFEFF/, '')
}

const TIME = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/g

/** SubRip → WebVTT: dots in the times, no colour / position tags the browser would print */
export function srtToVtt(srt: string): string {
  const body = srt
    .replace(/\r\n?/g, '\n')
    .replace(/^\uFEFF/, '')
    .replace(TIME, (_m, h, m, s, ms) => `${h.padStart(2, '0')}:${m}:${s}.${ms.padEnd(3, '0')}`)
    .replace(/\{\\[^}]*\}/g, '')                // {\an8} and other ASS overrides
    .replace(/<\/?font[^>]*>/gi, '')
    .trim()
  return `WEBVTT\n\n${body}\n`
}

function seconds(t: string): number {
  const p = t.split(':').map(Number)
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]
}

function stamp(s: number): string {
  const ms = Math.round(s * 1000)
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const sec = Math.floor((ms % 60_000) / 1000)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`
}

const CUE_TIMES = /^((?:\d+:)?\d{2}:\d{2}\.\d{3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}\.\d{3})(.*)$/

/**
 * Cues moved `offset` seconds earlier: the player's converted stream starts at `offset` in the
 * film (its time 0 is that moment). Cues over before it are dropped.
 */
export function shiftVtt(vtt: string, offset: number): string {
  if (!offset) return vtt
  const blocks = vtt.replace(/\r\n?/g, '\n').split(/\n{2,}/)
  const out: string[] = []
  for (const block of blocks) {
    const lines = block.split('\n')
    const i = lines.findIndex((l) => CUE_TIMES.test(l))
    if (i < 0) { out.push(block); continue }
    const [, a, b, rest] = CUE_TIMES.exec(lines[i])!
    const start = seconds(a) - offset
    const end = seconds(b) - offset
    if (end <= 0) continue
    lines[i] = `${stamp(Math.max(0, start))} --> ${stamp(end)}${rest}`
    out.push(lines.join('\n'))
  }
  return `${out.join('\n\n')}\n`
}

const vttCache = new Map<string, string>()

const vttRuns = new Map<string, Promise<string>>()
const inVttSlot = slotLimiter(Number(process.env.SUBTITLE_PARALLEL) || 2)

/** A track converted by ffmpeg: one run per track (shared by those asking), two at once. */
function ffmpegVtt(key: string, args: string[]): Promise<string> {
  return sharedRun(vttRuns, key, () => inVttSlot(async () => {
    const { stdout } = await execFileAsync(FFMPEG, ['-v', 'error', '-nostdin', ...args, '-f', 'webvtt', '-'],
      { timeout: 180_000, maxBuffer: 32 * 1024 * 1024 })
    return stdout
  }))
}

/** A track of `listSubtitles` as WebVTT (cached while the file does not change), or null when it is not there. */
export async function subtitleVtt(video: string, id: string, offset = 0): Promise<string | null> {
  const track = (await listSubtitles(video)).find((t) => t.id === id)
  if (!track) return null
  let vtt: string
  if (id.startsWith('f:')) {
    const file = path.join(path.dirname(video), id.slice(2))
    const st = await fs.promises.stat(file)
    if (!st.isFile() || st.size > MAX_SIDE_BYTES) return null
    const key = `${file}|${st.size}|${st.mtimeMs}`
    const hit = vttCache.get(key)
    const ext = path.extname(file).toLowerCase()
    if (hit) vtt = hit
    else if (ext === '.srt' || ext === '.vtt') {
      const text = decodeText(await fs.promises.readFile(file))
      vtt = ext === '.vtt' && /^WEBVTT/.test(text) ? text : srtToVtt(text)
    } else {
      vtt = await ffmpegVtt(key, ['-i', file])
    }
    remember(key, vtt)
  } else {
    const st = await fs.promises.stat(video)
    const key = `${video}|${st.size}|${st.mtimeMs}|${id}`
    vtt = vttCache.get(key) ?? await ffmpegVtt(key, ['-i', video, '-map', `0:${Number(id.slice(2))}`])
    remember(key, vtt)
  }
  return shiftVtt(vtt, offset)
}

function remember(key: string, vtt: string) {
  if (vttCache.has(key)) return
  if (vttCache.size >= 40) vttCache.delete(vttCache.keys().next().value as string)
  vttCache.set(key, vtt)
}

/**
 * The sound tracks of a video, for the player's « Langue » menu: a film kept with its French and
 * original sound (movix: one file per film). Index = position among the audio tracks (-map 0:a:N).
 */
export interface AudioTrack {
  index:    number
  label:    string
  /** ISO 639-1 when known (« fr », « en ») */
  lang:     string | null
  /** What a player takes by itself (flagged default, else the first) */
  default:  boolean
  channels: number | null
}

export function audioTracks(p: ProbeResult): AudioTrack[] {
  const audios = p.streams.filter((s) => s.codec_type === 'audio')
  const flagged = audios.findIndex((s) => s.disposition?.default === 1)
  const tracks = audios.map((s, i): AudioTrack => {
    const lang = tagLang(s.tags?.language)
    return {
      index: i, lang, default: i === (flagged >= 0 ? flagged : 0), channels: s.channels ?? null,
      label: langName(lang) ?? (s.tags?.title?.trim() || `Piste ${i + 1}`),
    }
  })
  const seen = new Map<string, number>()
  for (const t of tracks) {
    const n = (seen.get(t.label) ?? 0) + 1
    seen.set(t.label, n)
    if (n > 1) t.label = `${t.label} ${n}`
  }
  return tracks
}
