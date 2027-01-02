#!/usr/bin/env python3
"""
fusion.py — the files of one film or episode made one: the finest picture, every language, every subtitle.

    python3 fusion.py Film.VF.mp4 Film.VOSTFR.mkv [-o Film.mkv] [--langue-vo en] [--supprimer]
    python3 fusion.py --json --join '[["S01E02", [["/…/a.mp4", "VF"], ["/…/b.mp4", "VOSTFR"]]]]' --dest /media/series

From the owner's script (January 2027), and its idea: the versions of a film share their music and their noises, only the voices
differ. Comparing these says where the sound of one goes on the picture of the other, to a hundredth of a second, even when they
come from two sites. The finest picture is kept, the sounds and the subtitles of the others join it, nothing is encoded again, and
the language is chosen in the player.

What Nexus changed: an MP4 stays one (an iPhone does not play an MKV by itself); more places of the film are compared and all those
that say something must agree (another cut, another speed: the files stay apart); the subtitles next to a file move with its sound;
a picture with subtitles written on it is never the one kept; the file made is read again, its sounds against each other, before the
others go. movix.py uses it too, to put in a file the sound it lacks (`offset`, `put_together`).
"""

import nexus_cli

JSON_MODE = nexus_cli.early_json()

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from typing import NamedTuple

try:
    import numpy as np
except ImportError:         # (scripts/deploy.sh installs it)
    np = None

# ── What a file holds ────────────────────────────────────────────────────────

FILM_EXTS = (".mp4", ".mkv", ".m4v", ".mov", ".avi", ".webm")
SUB_EXTS = (".srt", ".vtt", ".ass", ".ssa")
SUB_WORDS = {"fr": {"fr", "fre", "fra", "french", "francais", "français", "vf", "vff", "vostfr"},
             "en": {"en", "eng", "english", "anglais", "vosta"}}
FRENCH_AUDIO = {"fr", "fre", "fra"}
ISO_639_2 = {"en": ("eng",), "ja": ("jpn",), "ko": ("kor",), "es": ("spa",), "it": ("ita",), "de": ("ger", "deu"),
             "zh": ("chi", "zho", "cmn"), "cn": ("chi", "zho", "yue"), "pt": ("por",), "ru": ("rus",), "nl": ("dut", "nld"),
             "sv": ("swe",), "da": ("dan",), "no": ("nor",), "fi": ("fin",), "is": ("ice", "isl"), "pl": ("pol",), "tr": ("tur",),
             "th": ("tha",), "vi": ("vie",), "ar": ("ara",), "he": ("heb",), "fa": ("per", "fas"), "id": ("ind",), "tl": ("tgl", "fil"),
             "cs": ("cze", "ces"), "sk": ("slo", "slk"), "el": ("gre", "ell"), "hu": ("hun",), "ro": ("rum", "ron"), "bg": ("bul",),
             "sr": ("srp",), "hr": ("hrv",), "uk": ("ukr",), "ca": ("cat",), "hi": ("hin",), "te": ("tel",), "ta": ("tam",),
             "ml": ("mal",), "kn": ("kan",), "bn": ("ben",), "mr": ("mar",), "pa": ("pan",), "gu": ("guj",), "ur": ("urd",),
             "or": ("ori", "ory"), "as": ("asm",)}


def iso3(code):
    """A sound / subtitle track's language as ISO 639-2 (« fre », « eng »), None when unknown."""
    code = (code or "").strip().lower().split("-")[0]
    if not code or code in ("und", "unk", "mis", "zxx", "mul"):
        return None
    if code in FRENCH_AUDIO or code == "french":
        return "fre"
    return ISO_639_2.get(code, (code,))[0] if len(code) == 2 else code


class Track(NamedTuple):
    """A sound or a subtitle track inside a file."""
    codec: str
    lang: str = None                    # ISO 639-2, None unknown
    forced: bool = False                # (subtitles: of the signs and the foreign lines only)
    quebec: bool = False                # France's dub and Québec's are two sounds

    def same_as(self, other):
        return (self.lang, self.forced, self.quebec) == (other.lang, other.forced, other.quebec)


def probe_film(path):
    """What ffprobe says of a film file: {"duration", "codec", "width", "height", "bits", "bandwidth", "audio": [ISO 639-2 or None],
    "subs": [« fre », « eng »…], not the forced ones, "sounds", "texts": [Track], all of them}; None when it cannot read it."""
    try:
        r = subprocess.run(["ffprobe", "-v", "error", "-show_entries",
                            "format=duration,bit_rate:stream=codec_type,codec_name,width,height,pix_fmt:stream_tags=language,title"
                            ":stream_disposition=forced,attached_pic", "-of", "json", path], capture_output=True, text=True, timeout=60)
        d = json.loads(r.stdout or "{}")
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    streams = [s for s in d.get("streams") or [] if not (s.get("disposition") or {}).get("attached_pic")]
    if not streams:
        return None
    v = next((s for s in streams if s.get("codec_type") == "video"), {})

    def track(s):
        said = s.get("tags") or {}
        quebec = bool(re.search(r"\bvfq\b|qu[ée]b|canad", said.get("title") or "", re.I)) or (said.get("language") or "").lower() == "fr-ca"
        return Track(s.get("codec_name") or "", iso3(said.get("language")), bool((s.get("disposition") or {}).get("forced")), quebec)

    def number(x):
        try:
            return float(x)
        except (TypeError, ValueError):
            return None
    sounds, texts = ([track(s) for s in streams if s.get("codec_type") == kind] for kind in ("audio", "subtitle"))
    whole = d.get("format") or {}
    return {"duration": number(whole.get("duration")), "codec": v.get("codec_name"), "width": v.get("width"), "height": v.get("height"),
            "bits": 10 if re.search(r"p?1[02](le|be)?$", v.get("pix_fmt") or "") else 8, "bandwidth": number(whole.get("bit_rate")),
            "audio": [x.lang for x in sounds], "subs": [x.lang for x in texts if not x.forced], "sounds": sounds, "texts": texts}


def film_hint(path):
    """(TMDB id, language asked) in a film's hint (« .Film.mp4.nexus.json », written by Nexus after a download)."""
    try:
        with open(hint_of(path), encoding="utf-8") as f:
            hint = json.load(f)
        return int(hint["tmdb_id"]), hint.get("lang")
    except (OSError, ValueError, KeyError, TypeError):
        return None, None


def hint_of(path):
    return os.path.join(os.path.dirname(path), f".{os.path.basename(path)}.nexus.json")


def film_versions(path, info=None, told=None):
    """What a film's or an episode's file holds: {"VF": a French sound, "VOSTFR" / "VOSTA": the original sound with French /
    English subtitles, "vo": the original sound}. From its sound tracks' languages, else from the language
    the download asked (hint), else from its name (« VF/ », « - VOSTFR »…): French by default. told: what Nexus knows of an
    episode's file (its folders, the download that made it): surer than what an only sound says of itself."""
    info = info if info is not None else (probe_film(path) or {})
    words = set(re.findall(r"[a-z]+", "/".join(path.lower().replace("\\", "/").split("/")[-2:]))) if not told else {told.lower()}
    asked = told or film_hint(path)[1]
    burned = "vostfr" in words or asked == "VOSTFR"         # a VOSTFR player's video: the subtitles are in the picture
    audio = info.get("audio") or []
    known = [a for a in audio if a] if len(audio) > 1 or told in (None, "MULTi") else []
    if known:
        fr, vo = "fre" in known, any(a != "fre" for a in known)
    elif "multi" in words and len(audio) > 1:
        fr = vo = True
    else:
        vo = burned or asked in ("VOSTA", "VO") or "vosta" in words
        fr = not vo
    subs = info.get("subs") or []
    return {"VF": fr, "VOSTFR": vo and (bool(sidecars(path, "fr")) or "fre" in subs or (burned and not known)),
            "VOSTA": vo and (bool(sidecars(path, "en")) or "eng" in subs), "vo": vo}


def sounds_of(info, have, original=None):
    """The language of each sound of a file (ISO 639-2): of one that holds a single language, that one, whatever they say."""
    def one(said):
        if have["VF"] != have["vo"]:
            return "fre" if have["VF"] else said if said and said != "fre" else original or "und"
        return said or original or "und"
    return [one(said) for said in info.get("audio") or []]


def written_on_it(path, info, have):
    """Whether its French subtitles are written on the picture: it has some, and they are nowhere else."""
    return have["VOSTFR"] and not (sidecars(path, "fr") or "fre" in (info.get("subs") or []))


# ── Its picture ──────────────────────────────────────────────────────────────

GRADES = (("4K", 1800), ("1440p", 1300), ("1080p", 1000), ("720p", 675), ("480p", 440), ("360p", 0))      # the lines each one shows
LEAST_WEIGHT = 0.7               # bits for a pixel each second (H.264) under which a picture shows less than its size says
WORTH = {None: 1, "h264": 1, "mpeg4": 0.6, "mpeg2video": 0.5}       # what a bit shows in the others: 1.7 (HEVC, AV1, VP9)


def shown(t):
    """The lines a picture shows: a wide one's by its width (1920 × 804: 1080), fewer when it weighs too little for its size. 0: not known."""
    width, height = t.get("width") or 0, t.get("height") or 0
    weight = (t.get("bandwidth") or 0) * WORTH.get(t.get("codec"), 1.7)
    share = (weight / (LEAST_WEIGHT * width * height)) ** 0.5 if weight and width and height else 1
    return int(max(height, width * 9 // 16) * min(1, share))


def grade(t):
    lines = shown(t)
    return next(name for name, least in GRADES if lines >= least) if lines else None


def finer_picture(new, old):
    """Whether a picture is of a higher grade than another one: not known, it is not, and any is than one that is not."""
    names = [name for name, _ in GRADES]
    return bool(grade(new)) and (not grade(old) or names.index(grade(new)) < names.index(grade(old)))


def quality(path):
    """The picture of a file that is there, by its size (« 1080p »), None when it is not known."""
    seen = nexus_cli.probe_picture(path) or {}
    return grade({k: seen.get(k) for k in ("width", "height")})


def finest_first(info):
    """A sort key: the higher grade, then what every device plays (H.264, HEVC), then the one that shows the most."""
    names = [name for name, _ in GRADES]
    plays = info.get("codec") == "hevc" or (info.get("codec") == "h264" and info.get("bits") != 10)
    return (names.index(grade(info)) if grade(info) else len(names), not plays,
            -(info.get("bandwidth") or 0) * WORTH.get(info.get("codec"), 1.7))


# ── Files and their subtitles ────────────────────────────────────────────────

def remove(*paths):
    for p in paths:
        try:
            os.remove(p)
        except OSError:
            pass


def room_for(path, need):
    """Whether a file of that size fits where `path` is."""
    try:
        return shutil.disk_usage(os.path.dirname(path) or ".").free > need + nexus_cli.SPARE_ROOM
    except OSError:
        return True


def in_library(path, root):
    """Whether a path given is the one of a video of the folder downloaded to."""
    return isinstance(path, str) and os.path.realpath(path).startswith(os.path.realpath(root) + os.sep) and path.lower().endswith(FILM_EXTS)


def in_place(existing):
    """(path, ffmpeg's container) of what takes the place of a file there: its own name, so the same title in Nexus (its progress);
    an .mkv (OxTorrent) stays one, what is neither that nor an MP4 becomes one."""
    ext = os.path.splitext(existing)[1].lower()
    return (existing if ext in (".mp4", ".m4v", ".mov", ".mkv") else os.path.splitext(existing)[0] + ".mp4"), "matroska" if ext == ".mkv" else "mp4"


def forget_old(existing, final):
    """The file replaced by one of another name goes, with its hint."""
    if final != existing:
        remove(existing, hint_of(existing))


def forget_file(path, root):
    """A file another one has taken the languages of goes: with its hint, its subtitles, and its folders once nothing is left in them."""
    remove(path, hint_of(path), *(os.path.splitext(path)[0] + end for end in subtitles_beside(path)))
    d, root = os.path.dirname(os.path.realpath(path)), os.path.realpath(root)
    while d.startswith(root + os.sep):
        try:
            os.rmdir(d)
        except OSError:                 # not empty
            break
        d = os.path.dirname(d)


def subtitles_file(video, code="fr"):
    """The subtitles' file next to a video: shown by itself (« .default »)."""
    return os.path.splitext(video)[0] + f".{code}.default.srt"


def plain_subtitles(path):
    """« Film.fr.default.srt » → « Film.fr.srt »: with both sounds, French subtitles are not shown by
    themselves (the player shows them with the original sound, Jellyfin as its settings say)."""
    return re.sub(r"\.default(\.[a-z]+)$", r"\1", path)


def subtitles_beside(video):
    """Every subtitle file next to a video, as what its name adds to the video's (« .fr.srt », « .en.default.srt », « .fr.forced.srt »…)."""
    d, base = os.path.dirname(video), os.path.splitext(os.path.basename(video))[0]
    try:
        return [n[len(base):] for n in sorted(os.listdir(d)) if n.startswith(base + ".") and n.lower().endswith(SUB_EXTS)]
    except OSError:
        return []


def _words(end):
    """What the name of a subtitle file says: « .fr.forced.srt » → {"fr", "forced"}."""
    return set(end[1:].lower().split(".")[:-1])


def sidecars(video, code):
    """Subtitle files in a language next to a video, not forced ones."""
    return [os.path.splitext(video)[0] + end for end in subtitles_beside(video) if SUB_WORDS[code] & _words(end) and "forced" not in _words(end)]


def hide_subtitles(video, but=None):
    """The subtitles next to a video are not shown by themselves any more."""
    for old in [x for code in SUB_WORDS for x in sidecars(video, code)]:
        if old != but and plain_subtitles(old) != old:
            os.replace(old, plain_subtitles(old))


def write_subtitles(video, code, srt, shown=True):
    """Subtitles in a file next to a video; shown: by themselves, then alone to be (the others wait to be chosen)."""
    path = subtitles_file(video, code)
    if shown:
        hide_subtitles(video, but=path)
    with open(path if shown else plain_subtitles(path), "w", encoding="utf-8") as f:
        f.write(srt)


_MOMENT = re.compile(r"(?:(\d+):)?(\d{1,2}):(\d{2})([.,])(\d{1,3})")


def moved_text(text, late):
    """Subtitles (SubRip, WebVTT, ASS) with `late` seconds added to their clock; the lines over before it starts go."""
    def moved(m):
        seconds = int(m[1] or 0) * 3600 + int(m[2]) * 60 + int(m[3]) + int(m[5]) / 10 ** len(m[5]) + late
        ends.append(seconds)
        whole = round(max(seconds, 0) * 10 ** len(m[5]))
        s, rest = divmod(whole, 10 ** len(m[5]))
        hours = f"{s // 3600:0{len(m[1])}d}:" if m[1] else f"{s // 3600:02d}:" if s >= 3600 else ""
        return f"{hours}{s // 60 % 60:02d}:{s % 60:02d}{m[4]}{rest:0{len(m[5])}d}"
    out = []
    for block in re.split(r"(\n\s*\n)", text.replace("\r\n", "\n")):
        lines, dropped = block.split("\n"), False
        for i, line in enumerate(lines):
            ends = []
            if "-->" in line:
                lines[i] = _MOMENT.sub(moved, line, count=2)
                dropped = len(ends) == 2 and ends[1] <= 0
            elif line.startswith(("Dialogue:", "Comment:")):
                said = _MOMENT.sub(moved, line, count=2)
                lines[i] = None if len(ends) == 2 and ends[1] <= 0 else said
        if not dropped:
            out.append("\n".join(x for x in lines if x is not None))
    return "".join(out)


def _read_text(path):
    with open(path, "rb") as f:
        raw = f.read(8 * 1024 * 1024)
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return raw.decode("cp1252", "replace")


# ── Where a sound goes ───────────────────────────────────────────────────────
# The owner's method: of each sound, how the strength of sixteen bands of it varies, a hundred times a second. Two versions of a
# film vary together where the music and the noises are, whatever the voices: the delay at which they do the most is the one to apply.

SR, HOP, WIN, BANDS = 8000, 80, 256, 16
STEP = HOP / SR                         # a hundredth of a second
HEARD = 90                              # seconds of sound compared at each place of the film
WIDE, FARTHEST = 60, 180                # …and how far around the other one is looked for it, more when one is longer
PLACES = (0.5, 0.15, 0.85, 0.3, 0.7, 0.04, 0.94, 0.4, 0.6, 0.22, 0.78)     # of the film, in the order they are asked
AT_LEAST = 5                            # places asked at least; most of them must say the same
AGREE = 0.05                            # seconds between two that do
SURE = 8                                # times the noise around it: sounds that have nothing in common reach 5 somewhere

NO_NUMPY = "numpy manque sur le serveur : les langues ne peuvent pas être réunies (sudo apt install python3-numpy)"
OTHER_CUT = "Leur montage est différent : les sons ne tombent pas au même endroit"
OTHER_SPEED = "Leur vitesse est différente (23,976 et 25 images par seconde) : les sons se décalent"
NOTHING_ALIKE = "Impossible de caler les deux sons : rien ne dit que c'est la même vidéo"


def _heard(path, start, seconds, track=0):
    """The fingerprint of a part of a sound: a row every 10 ms, None when there is nearly nothing there."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-ss", f"{start:.2f}", "-t", f"{seconds:.2f}", "-i", path, "-map", f"0:a:{track}",
                          "-af", "aresample=async=1:min_hard_comp=0.01:first_pts=0", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                         capture_output=True, timeout=600).stdout
    x = np.frombuffer(raw[:len(raw) // 4 * 4], np.float32)
    if len(x) < SR * 5:
        return None
    frames, window = np.lib.stride_tricks.sliding_window_view(x, WIN)[::HOP], np.hanning(WIN).astype(np.float32)
    rows = [np.log(np.abs(np.fft.rfft(frames[i:i + 4096] * window, axis=1))[:, 1:].reshape(-1, BANDS, WIN // 2 // BANDS).sum(2) + 1e-3)
            for i in range(0, len(frames), 4096)]
    change = np.diff(np.concatenate(rows), axis=0)
    return (change - change.mean(0)) / (change.std(0) + 1e-6)


def _alike(base, other, at, seconds, margin, tracks=(0, 0)):
    """How alike two sounds are around second `at`, for each delay of `other` from -margin to +margin (a value every 10 ms), in times
    the noise there is; None where there is nothing to hear."""
    at = round(at / STEP) * STEP
    start = max(0.0, at - margin)
    with ThreadPoolExecutor(max_workers=2) as both:
        a, b = both.map(_heard, (base, other), (at, start), (seconds, at - start + margin + seconds), tracks)
    if a is None or b is None:
        return None
    n = 2 ** int(np.ceil(np.log2(len(a) + len(b))))
    whole = np.fft.irfft((np.fft.rfft(b, n, axis=0) * np.conj(np.fft.rfft(a, n, axis=0))).sum(1), n)
    reach = round(margin / STEP)
    lags = round((at - start) / STEP) - np.arange(-reach, reach + 1)
    there = np.where((lags > -len(a)) & (lags < len(b)), whole[lags % n], 0.0)
    return there / (_apart(there, int(np.argmax(there))).std() + 1e-9)


def _apart(alike, best):
    """What is not at the best delay, nor right next to it."""
    return np.delete(alike, slice(max(best - 10, 0), best + 11))


def _best(alike):
    """(the delay in seconds, how many times the noise it stands out)."""
    best = int(np.argmax(alike))
    return (best - len(alike) // 2) * STEP, float(alike[best] / (_apart(alike, best).std() + 1e-9))


def offset(base, other, tracks=(0, 0)):
    """(the seconds to add to the clock of `other` for its sound to fall on the picture of `base`, None), or (None, why not): nothing is
    alike, or it is not the same delay all along. tracks: which sound of each one."""
    if np is None:
        return None, NO_NUMPY
    lengths = nexus_cli.probe_duration(base), nexus_cli.probe_duration(other)
    if not all(lengths):
        return None, NOTHING_ALIKE
    length, margin = min(lengths), min(FARTHEST, max(WIDE, abs(lengths[0] - lengths[1]) + 15))
    speeds = abs(max(lengths) / length - 25 / 23.976) < 0.004
    said, total = {}, 0.0               # {second of the film: (the delay that fits best there, how sure)}, and every place together
    for share in PLACES:
        at = length * share
        try:
            alike = _alike(base, other, at, min(HEARD, length / 5), margin, tracks)
        except (OSError, ValueError, subprocess.SubprocessError) as e:
            print(f"fusion : {e}")
            return None, NOTHING_ALIKE
        if alike is None:
            continue
        total = total + alike
        said[at] = _best(alike)
        print(f"fusion : à {at:.0f} s, {said[at][0]:+.2f} s ({said[at][1]:.0f})")
        if len(said) < AT_LEAST:
            continue
        late, sure = _best(total)
        agree = [at for at, (there, _) in said.items() if abs(there - late) <= AGREE]
        others = sorted(x for x in said.values() if abs(x[0] - late) > AGREE)
        # A place that is sure of another delay, or two that say the same other one
        if any(x[1] >= SURE for x in others) or any(b[0] - a[0] <= AGREE for a, b in zip(others, others[1:])):
            return None, OTHER_SPEED if speeds else _why_apart(said)
        if sure >= SURE and len(agree) >= max(AT_LEAST - 1, len(said) * 0.6) and max(agree) - min(agree) > length * 0.5:
            return sorted(said[at][0] for at in agree)[len(agree) // 2], None
    return None, OTHER_SPEED if speeds else NOTHING_ALIKE


def _why_apart(said):
    """Why places do not agree: the delays on a line that grows with the film are a speed, 0.1 % (24 / 23.976) or 4 % (25)."""
    places = sorted((at, late) for at, (late, _) in said.items())
    slopes = sorted((y - x) / (b - a) for (a, x), (b, y) in zip(places, places[1:]))
    slope = slopes[len(slopes) // 2]
    on_it = sum(abs(y - x - slope * (b - a)) < 0.1 for (a, x), (b, y) in zip(places, places[1:]))
    return OTHER_SPEED if 0.0003 < abs(slope) < 0.05 and on_it > len(slopes) * 0.6 else OTHER_CUT


# ── One file ─────────────────────────────────────────────────────────────────

TEXTS = {"subrip": "srt", "mov_text": "srt", "text": "srt", "webvtt": "srt", "microdvd": "srt", "subviewer": "srt", "sami": "srt",
         "realtext": "srt", "ass": "ass", "ssa": "ass"}                       # text tracks, and the file each one makes
IN_MP4 = {"aac", "ac3", "eac3", "mp3", "alac", "flac", "opus", "dts"}         # the sounds an MP4 holds
CODES = {"fre": "fr", "eng": "en"}


def audio_args(tracks):
    """-map, language and default of sound tracks [(input, index, ISO 639-2)], the first played by itself."""
    args = []
    for k, (i, a, lang) in enumerate(tracks):
        args += ["-map", f"{i}:a:{a}", f"-metadata:s:a:{k}", f"language={lang}", f"-disposition:a:{k}", "default" if k == 0 else "0"]
    return args


def put_together(base, other, late, part, tracks, item, info, theirs=(), fmt="mp4"):
    """Writes `part`: the picture of `base`, the sounds `tracks` (audio_args', 0 `base`, 1 `other`, `late` seconds after on its clock), and
    the subtitles of both. theirs: (index, Track) of those of `other`. An MP4 keeps text beside it: in the .srt / .ass files returned
    with its name {what it adds to the video's: written for now}. None when it failed; NoRoom when it does not fit."""
    args, beside, k = ["-map", "0:V:0", *audio_args(tracks)], {}, 0
    extra = []
    for i, text in enumerate(info.get("texts") or []):
        # (an MP4's text in an .mkv is told as SubRip: there is no such thing in it)
        args += ["-map", f"0:s:{i}", f"-c:s:{k}", "srt" if fmt == "matroska" and text.codec == "mov_text" else "copy"]
        k += 1
    for i, text in theirs:
        if fmt == "matroska":
            args += ["-map", f"1:s:{i}", f"-c:s:{k}", "srt" if text.codec not in ("subrip", "ass", "ssa", "webvtt") and text.codec in TEXTS else "copy"]
            k += 1
        elif text.codec in TEXTS:
            kind, code = TEXTS[text.codec], CODES.get(text.lang, text.lang or "und")
            end = f".{code}{'.forced' if text.forced else ''}.{kind}"
            if end not in beside:
                beside[end] = f"{part}{end}"
                extra += ["-map", f"1:s:{i}", "-c:s", "copy" if kind == "ass" else "srt", "-f", kind, beside[end]]
    if fmt == "matroska":
        args += ["-map", "0:t?", "-map", "1:t?"]                # the fonts of ASS subtitles
    done = nexus_cli.ffmpeg_download(base, part, item, None, extra_before_input=("-fflags", "+genpts"), more_inputs=[other], output_args=args,
                                     fmt=fmt, late=late, more_outputs=extra)
    if not done:
        remove(part, *beside.values())
        return None
    return beside


def rightly_made(part, info, sounds, pairs):
    """Whether the file made has the whole picture and every sound, each in time with the first ones: `pairs` [(index of a sound there,
    index of one that joined)] are compared again, as they play."""
    made = probe_film(part) or {}
    if len(made.get("audio") or []) != sounds or (made.get("width"), made.get("height")) != (info.get("width"), info.get("height")):
        return False
    if (made.get("duration") or 0) < (info.get("duration") or 0) - 5:
        return False
    for pair in pairs:
        places = [_alike(part, part, made["duration"] * share, min(HEARD, made["duration"] / 5), 5, pair) for share in (0.2, 0.5, 0.8)]
        late = _best(sum(x for x in places if x is not None))[0] if any(x is not None for x in places) else 0
        if abs(late) > AGREE:
            print(f"fusion : le son ajouté est décalé de {late:.2f} s dans le fichier écrit")
            return False
    return True


class Copy(NamedTuple):
    """A file of a title, and what Nexus says of its language (film_versions' `told`)."""
    path: str
    told: str = None


class Made(NamedTuple):
    """What came of files put together: the one they are in, those that went, or why they stay apart."""
    path: str = None
    gone: tuple = ()
    why: str = None


WRITTEN_ON_IT = "Les sous-titres de la VOSTFR sont écrits dans son image : elle reste à part"
UNREADABLE = "Un des fichiers est illisible"
FAILED = "Le fichier n'a pas pu être écrit, rien n'a été supprimé"


def fuse(copies, root, item="", original=None):
    """One file out of those of a title: the finest picture takes the sounds and the subtitles it lacks from the others, which go once
    the file made was checked. A file that brings nothing goes too, when it is the same film for sure. original: the language of the
    title (ISO 639-1), for a sound that does not say its own."""
    seen = {}
    for c in copies:
        info = probe_film(c.path)
        if not info or not info["audio"] or not info["width"]:
            return Made(why=UNREADABLE)
        have = film_versions(c.path, info, c.told)
        seen[c.path] = info, have, written_on_it(c.path, info, have)
    keep, *rest = sorted(copies, key=lambda c: (seen[c.path][2], *finest_first(seen[c.path][0])))
    final, gone, why = keep.path, [], None
    for c in rest:
        try:
            path, why_not = _into(Copy(final, "MULTi" if gone else keep.told), c, root, item, iso3(original))
        except nexus_cli.NoRoom as e:
            path, why_not = None, str(e)
        if path:
            final = path
            gone.append(c.path)
        why = why or why_not
    return Made(final if gone else None, tuple(gone), why)


def _into(keep, c, root, item, original):
    """What `c` has and `keep` has not, put in `keep`. (its path, None) once `c` is gone, else (None, why not)."""
    info, theirs = probe_film(keep.path) or {}, probe_film(c.path) or {}
    have, brings = film_versions(keep.path, info, keep.told), film_versions(c.path, theirs, c.told)
    own, others = sounds_of(info, have, original), sounds_of(theirs, brings, original)
    if written_on_it(c.path, theirs, brings) and not (sidecars(keep.path, "fr") or "fre" in info["subs"]):
        return None, WRITTEN_ON_IT

    def named(langs, tracks):
        return [t._replace(lang=l) for l, t in zip(langs, tracks)]
    mine, them = named(own, info["sounds"]), named(others, theirs["sounds"])
    added = [(1, i, t.lang) for i, t in enumerate(them) if not any(t.same_as(x) for x in mine)]
    # Two sounds in the same language are nearly the same; else the music and the noises tell
    pair = next(((i, j) for i, x in enumerate(mine) for j, y in enumerate(them) if x.same_as(y)), (0, 0))
    nexus_cli.emit("progress", item=item, percent=None, note="Comparaison des deux sons…")
    late, why = offset(keep.path, c.path, pair)
    if late is None:
        return None, why
    final, fmt = in_place(keep.path)
    texts = [(i, t) for i, t in enumerate(theirs["texts"]) if not any(t.same_as(x) for x in info["texts"])
             and not (t.lang in CODES and not t.forced and sidecars(keep.path, CODES[t.lang]))]
    # Pictures of subtitles (Blu-ray, DVD), or a sound of a disc: an MP4 does not hold them
    if fmt == "mp4" and (any(t.codec not in TEXTS for _, t in texts) or any(them[i].codec not in IN_MP4 for _, i, _ in added)):
        final, fmt = os.path.splitext(final)[0] + ".mkv", "matroska"
        if os.path.exists(final):
            return None, f"{os.path.basename(final)} existe déjà"
    beside = {}
    if added or texts or final != keep.path:
        if not room_for(final, os.path.getsize(keep.path) + os.path.getsize(c.path) * 0.15):
            raise nexus_cli.NoRoom(os.path.getsize(keep.path))
        part = str(nexus_cli.part_path(final))
        nexus_cli.emit("progress", item=item, percent=0, note="Réunion des deux fichiers…")
        tracks = [*((0, i, l) for i, l in enumerate(own)), *added]
        beside = put_together(keep.path, c.path, late, part, tracks, item, info, texts, fmt)
        if beside is None:
            return None, FAILED
        nexus_cli.emit("progress", item=item, percent=100, note="Vérification…")
        if not rightly_made(part, info, len(tracks), [(pair[0], len(own) + k) for k in range(len(added))]):
            remove(part, *beside.values())
            return None, FAILED
        move_film(keep.path, final)     # (its hint; an MP4 that becomes an .mkv)
        os.replace(part, final)
    # Its subtitles, on the clock of the picture kept
    for end, path in [*((e, os.path.splitext(c.path)[0] + e) for e in subtitles_beside(c.path)), *beside.items()]:
        join_subtitles(path, final, end, late if path not in beside.values() else 0)
    if have["VF"] or brings["VF"]:
        hide_subtitles(final)           # (shown with the original sound by the player)
    forget_file(c.path, root)
    return final, None


def join_subtitles(path, video, end, late):
    """A file of subtitles goes next to a video, whose clock is `late` seconds after its own; the one in that language stays when there is one."""
    code = next((c for c, words in SUB_WORDS.items() if words & _words(end)), None)
    there = [e for e in subtitles_beside(video) if ("forced" in _words(e)) == ("forced" in _words(end))
             and (SUB_WORDS[code] & _words(e) if code else e == end)]
    target = os.path.splitext(video)[0] + end
    if there or os.path.exists(target):
        remove(path)
    elif abs(late) < 0.03:
        shutil.move(path, target)
    else:
        with open(target, "w", encoding="utf-8") as f:
            f.write(moved_text(_read_text(path), late))
        remove(path)


def move_film(path, final):
    """A video goes by another name: with its hint, its subtitles."""
    if final == path:
        return
    ends = subtitles_beside(path) if os.path.splitext(path)[0] != os.path.splitext(final)[0] else ()
    os.makedirs(os.path.dirname(final), exist_ok=True)
    for old, new in ((path, final), (hint_of(path), hint_of(final)), *((os.path.splitext(path)[0] + end, os.path.splitext(final)[0] + end) for end in ends)):
        if os.path.exists(old):
            os.replace(old, new)


# ── Run by Nexus, or by hand ─────────────────────────────────────────────────

def _groups(text, root):
    """--join: [[name, [[path, language Nexus says, or null], …], the language of the title or null], …], files of `root` only."""
    try:
        groups = [(str(name), [Copy(path, told) for path, told in files], more[0] if more else None) for name, files, *more in json.loads(text)]
    except (ValueError, TypeError):
        groups = []
    if not groups or not all(len(files) > 1 and all(in_library(c.path, root) and (c.told is None or isinstance(c.told, str)) for c in files)
                             for _, files, _ in groups):
        nexus_cli.fail("Fichiers à réunir invalides")
    return groups


def _weight(paths):
    return sum(os.path.getsize(p) for p in paths if os.path.exists(p))


def json_join(args):
    groups, stats = _groups(args.join, args.dest or "/"), {"ok": 0, "failed": 0, "skipped": 0}
    if np is None:
        nexus_cli.fail(NO_NUMPY)
    for i, (name, files, original) in enumerate(groups, 1):
        files = [c for c in files if os.path.isfile(c.path)]            # (as the library has it)
        nexus_cli.emit("item_start", name=name, index=i, total=len(groups))
        before = _weight(c.path for c in files)
        made = fuse(files, args.dest, name, original) if len(files) > 1 else Made(why="Il n'y a plus qu'un fichier")
        if made.path:
            have = film_versions(made.path, told="MULTi")
            left = _weight({made.path, *(c.path for c in files)})
            nexus_cli.emit("item_done", name=name, path=made.path, quality=quality(made.path), joined=True, freed=max(before - left, 0),
                           langs=[l for l in ("VF", "VOSTFR", "VOSTA") if have[l]], gone=list(made.gone), why=made.why)
            stats["ok"] += 1
        else:
            nexus_cli.emit("item_skipped", name=name, reason="apart", why=made.why)
            stats["skipped"] += 1
    nexus_cli.emit("done", **stats)


def by_hand(files, out, original=None):
    """The same on links to the files, in a folder of its own next to the result: the originals are not touched."""
    import tempfile
    with tempfile.TemporaryDirectory(prefix=".fusion-", dir=os.path.dirname(os.path.abspath(out))) as d:
        copies = []
        for i, f in enumerate(map(os.path.abspath, files)):
            folder = os.path.join(d, f"{i}-{os.path.basename(os.path.dirname(f))}")         # (« VF/ », « VOSTFR/ » say the language)
            os.mkdir(folder)
            for x in (f, *(os.path.splitext(f)[0] + end for end in subtitles_beside(f))):
                os.symlink(x, os.path.join(folder, os.path.basename(x)))
            copies.append(Copy(os.path.join(folder, os.path.basename(f))))
        made = fuse(copies, d, os.path.basename(out), original)
        if made.path:
            ends = subtitles_beside(made.path)
            base = os.path.splitext(out)[0]
            final = base + os.path.splitext(made.path)[1]
            for end in ends:
                shutil.copy(os.path.splitext(made.path)[0] + end, base + end)
            shutil.move(made.path, final)
            made = made._replace(path=final)
        return made


def main():
    p = argparse.ArgumentParser(description="Réunit la VF et la VO / VOSTFR d'un film ou d'un épisode en un seul fichier, sans rien réencoder.")
    p.add_argument("files", nargs="*", metavar="FICHIER")
    p.add_argument("-o", "--sortie", help="le fichier à écrire (sinon « … (fusion) » à côté du premier)")
    p.add_argument("--langue-vo", help="en, ja, ko… : pour un son qui ne dit pas sa langue")
    p.add_argument("--supprimer", action="store_true", help="supprime les originaux une fois le résultat vérifié")
    p.add_argument("--json", action="store_true", help="JSON Lines output for Nexus")
    p.add_argument("--join", metavar="JSON", help="Nexus: [[name, [[path, language], …], original language], …]")
    p.add_argument("--dest", metavar="DOSSIER", help="Nexus: the library the files are in")
    args = p.parse_args()
    if args.json:
        return json_join(args)
    if len(args.files) < 2 or not all(map(os.path.isfile, args.files)):
        sys.exit("Donne au moins deux fichiers du même film.")
    out = args.sortie or "{0} (fusion){1}".format(*os.path.splitext(args.files[0]))
    if os.path.exists(out):
        sys.exit(f"{out} existe déjà.")
    made = by_hand(args.files, out, args.langue_vo)
    if not made.path:
        sys.exit(f"{made.why}. Les originaux sont intacts.")
    print(f"Terminé : {made.path} ({_weight([made.path]) / 1e9:.2f} Go, au lieu de {_weight(args.files) / 1e9:.2f} Go)")
    if made.why:
        print(f"Un des fichiers n'y est pas, rien n'est supprimé : {made.why}.")
    elif args.supprimer:
        remove(*(f for f in args.files if os.path.realpath(f) != os.path.realpath(made.path)))
        print("Originaux supprimés.")


if __name__ == "__main__":
    main()
