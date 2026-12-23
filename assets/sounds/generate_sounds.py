#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# ═══════════════════════════════════════════════════════════════════
# ARVEXA — SILENT LUXURY SOUND SYSTEM
# Script source de génération des fichiers audio ORIGINAUX (v10.18)
# ═══════════════════════════════════════════════════════════════════
# Ce script RÉGÉNÈRE les 9 fichiers .mp3 du catalogue ARVEXA (8 sons
# approuvés + la variante « fin du temps » de timeAlert). Tout est
# SYNTHÉTISÉ par addition d'oscillateurs (aucun échantillon copié,
# aucune signature d'une marque existante, aucun bruitage téléchargé).
#
# Direction artistique validée : Silent Luxury — notes électroniques
# raffinées, textures cristallines discrètes, transitions courtes,
# aucune sonorité enfantine ni alerte agressive.
#
# Utilisation :
#   python3 generate_sounds.py          # régénère les .wav bruts + .mp3
# Prérequis : numpy + ffmpeg (encodage MP3).
# Sortie :   assets/sounds/<id>.mp3 (44,1 kHz mono 16 bits, ~48 kbps)
# ═══════════════════════════════════════════════════════════════════
import numpy as np
import subprocess
import tempfile
import os
import sys

SR = 44100          # fréquence d'échantillonnage
PEAK = 0.55         # crête cible commune (≈ -5,2 dBFS) — cohérence sonore
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)))


def t_axis(dur_ms):
    n = int(SR * dur_ms / 1000.0)
    return np.arange(n) / SR, n


def env_attack_decay(n, attack_ms, decay_tau_ms, hold_ms=0.0):
    """Enveloppe douce : attaque linéaire, plateau bref, décroissance exponentielle."""
    t = np.arange(n) / SR
    a = min(int(SR * attack_ms / 1000.0), n)
    env = np.ones(n)
    if a > 0:
        env[:a] = np.linspace(0.0, 1.0, a)
    hold = int(SR * hold_ms / 1000.0)
    if hold < n:
        rest = t[hold:] - t[hold] if n > hold else np.array([])
        env[hold:] = np.exp(-rest * 1000.0 / max(decay_tau_ms, 1e-6))
    return env


def note(freq, dur_ms, attack_ms=8.0, decay_tau_ms=60.0, partials=((1.0, 1.0),),
         detune_cents=0.0, glide_to=None):
    """Une note : fondamentale + partiels additionnels (ratios, amplitudes)."""
    t, n = t_axis(dur_ms)
    f = freq
    if glide_to:
        # glissando exponentiel doux (ex. softAlert)
        f_t = f * (glide_to / f) ** np.clip(t / max(t[-1], 1e-6), 0, 1)
    else:
        f_t = np.full(n, f)
    sig = np.zeros(n)
    for ratio, amp in partials:
        f_i = f_t * ratio
        phase = 2 * np.pi * np.cumsum(f_i) / SR
        if detune_cents:
            phase2 = 2 * np.pi * np.cumsum(f_i * (2 ** (detune_cents / 1200.0))) / SR
            sig += amp * 0.5 * (np.sin(phase) + np.sin(phase2))
        else:
            sig += amp * np.sin(phase)
    sig *= env_attack_decay(n, attack_ms, decay_tau_ms)
    return sig


def place(base, sig, at_ms):
    """Pose un signal dans le mix à `at_ms` (mixage additif)."""
    start = int(SR * at_ms / 1000.0)
    end = start + len(sig)
    if end > len(base):
        base = np.pad(base, (0, end - len(base)))
    base[start:end] += sig
    return base


def bandpass_noise(dur_ms, lo_hz, hi_hz, amp, attack_ms=2.0, decay_tau_ms=10.0):
    """Texture bruitée filtrée (souffle cristallin, chuchotis de navigation)."""
    t, n = t_axis(dur_ms)
    rng = np.random.default_rng(20261218)  # graine fixe : régénération IDENTIQUE
    x = rng.standard_normal(n)
    X = np.fft.rfft(x)
    freqs = np.fft.rfftfreq(n, 1.0 / SR)
    mask = (freqs >= lo_hz) & (freqs <= hi_hz)
    Xf = X * mask
    sig = np.fft.irfft(Xf, n)
    sig /= (np.max(np.abs(sig)) + 1e-9)
    sig *= amp * env_attack_decay(n, attack_ms, decay_tau_ms)
    return sig


def finalize(sig, fade_ms=2.0):
    """Limiteur doux + fondus de sécurité + normalisation à PEAK."""
    sig = np.tanh(sig * 1.1)          # soft-clip (aucune crispation numérique)
    m = int(SR * fade_ms / 1000.0)
    if m > 0 and len(sig) > 2 * m:
        fade = np.linspace(0, 1, m)
        sig[:m] *= fade
        sig[-m:] *= fade[::-1]
    peak = np.max(np.abs(sig)) or 1.0
    sig = sig / peak * PEAK
    return sig


# ═══════════════════════════════════════════════════════════════════
# CATALOGUE — durées cibles de la direction artistique validée
# ═══════════════════════════════════════════════════════════════════

def make_softClick():
    """Confirmation discrète d'une interaction importante. 40–80 ms (≈60)."""
    _, n = t_axis(60)
    mix = np.zeros(n)
    # corps : sine douce 1150 Hz, décroissance très courte
    mix = place(mix, note(1150, 60, attack_ms=2, decay_tau_ms=11,
                          partials=((1.0, 1.0), (2.06, 0.14))), 0)
    # contact tactile : micro-souffle filtré très bref
    mix = place(mix, bandpass_noise(18, 600, 2600, 0.16, 1, 6), 0)
    return finalize(mix)


def make_glassConfirm():
    """Confirmation élégante, note cristalline propre. 150–250 ms (≈210)."""
    _, n = t_axis(210)
    mix = np.zeros(n)
    # Do6 cristallin + partiels inharmoniques légers (verre, sans stridence)
    mix = place(mix, note(1046.5, 210, attack_ms=4, decay_tau_ms=68,
                          partials=((1.0, 1.0), (2.756, 0.13), (1.5, 0.09)),
                          detune_cents=2.5), 0)
    return finalize(mix)


def make_processingPulse():
    """Démarrage d'un traitement IA — souffle montant discret. 180–300 ms (≈260)."""
    _, n = t_axis(260)
    mix = np.zeros(n)
    # deux notes voisines montantes (C5 → E5), fondus se recouvrant
    mix = place(mix, note(523.25, 150, attack_ms=36, decay_tau_ms=52,
                          partials=((1.0, 1.0), (2.0, 0.20))), 0)
    mix = place(mix, note(659.25, 160, attack_ms=40, decay_tau_ms=58,
                          partials=((1.0, 1.0), (2.0, 0.20))), 105)
    # micro-texture cristalline au sommet du souffle
    mix = place(mix, note(2637.0, 120, attack_ms=52, decay_tau_ms=34,
                          partials=((1.0, 0.06),)), 90)
    return finalize(mix)


def make_successSignature():
    """Signature de réussite — DEUX notes harmonieuses ascendantes. 350–500 ms (≈450)."""
    _, n = t_axis(450)
    mix = np.zeros(n)
    # Mi5 puis La5 : reconnaissable, discret, identique sur toutes les pages
    mix = place(mix, note(659.25, 250, attack_ms=14, decay_tau_ms=95,
                          partials=((1.0, 1.0), (2.0, 0.22), (3.0, 0.07)),
                          detune_cents=3), 0)
    mix = place(mix, note(880.0, 270, attack_ms=14, decay_tau_ms=110,
                          partials=((1.0, 1.0), (2.0, 0.20), (3.0, 0.06)),
                          detune_cents=3), 180)
    return finalize(mix)


def make_softAlert():
    """Erreur / avertissement — note descendante douce. 180–300 ms (≈240)."""
    _, n = t_axis(240)
    mix = np.zeros(n)
    mix = place(mix, note(440.0, 220, attack_ms=12, decay_tau_ms=90,
                          partials=((1.0, 1.0), (2.0, 0.14)),
                          glide_to=329.63), 0)
    return finalize(mix)


def make_timeAlert():
    """Échéance d'examen — double pulsation douce même hauteur. 200–350 ms (≈290)."""
    _, n = t_axis(290)
    mix = np.zeros(n)
    for at in (0, 145):
        mix = place(mix, note(784.0, 120, attack_ms=8, decay_tau_ms=40,
                              partials=((1.0, 1.0), (2.0, 0.16))), at)
    return finalize(mix)


def make_timeAlertEnd():
    """FIN du temps — motif descendant distinct, identifiable, non agressif (≈340)."""
    _, n = t_axis(350)
    mix = np.zeros(n)
    mix = place(mix, note(784.0, 110, attack_ms=6, decay_tau_ms=34,
                          partials=((1.0, 1.0), (2.0, 0.15))), 0)
    mix = place(mix, note(659.25, 110, attack_ms=6, decay_tau_ms=34,
                          partials=((1.0, 1.0), (2.0, 0.15))), 90)
    mix = place(mix, note(523.25, 170, attack_ms=8, decay_tau_ms=62,
                          partials=((1.0, 1.0), (2.0, 0.15))), 180)
    return finalize(mix)


def make_achievement():
    """Accomplissement — arpège court chaleureux. 500–700 ms (≈640)."""
    _, n = t_axis(640)
    mix = np.zeros(n)
    warm = ((1.0, 1.0), (2.0, 0.34), (3.0, 0.10))  # timbre légèrement plus chaleureux
    for at, f in ((0, 523.25), (150, 659.25), (300, 783.99), (450, 1046.5)):
        mix = place(mix, note(f, 240 if at < 400 else 220, attack_ms=16,
                              decay_tau_ms=95, partials=warm), at)
    return finalize(mix)


def make_navigationWhisper():
    """Retour sonore facultatif (désactivé par défaut). 30–60 ms (≈45)."""
    _, n = t_axis(45)
    mix = np.zeros(n)
    mix = place(mix, bandpass_noise(45, 1500, 4200, 0.55, 6, 14), 0)
    mix = place(mix, note(1800.0, 40, attack_ms=4, decay_tau_ms=12,
                          partials=((1.0, 0.16),)), 2)
    return finalize(mix, fade_ms=1.5)


SOUNDS = {
    'softClick':          make_softClick,
    'glassConfirm':       make_glassConfirm,
    'processingPulse':    make_processingPulse,
    'successSignature':   make_successSignature,
    'softAlert':          make_softAlert,
    'timeAlert':          make_timeAlert,
    'timeAlertEnd':       make_timeAlertEnd,
    'achievement':        make_achievement,
    'navigationWhisper':  make_navigationWhisper,
}


def encode_mp3(wav_path, mp3_path):
    subprocess.run(
        ['ffmpeg', '-y', '-loglevel', 'error', '-i', wav_path,
         '-codec:a', 'libmp3lame', '-b:a', '48k', '-ac', '1', '-ar', str(SR),
         mp3_path],
        check=True)


def main():
    ok = True
    for name, fn in SOUNDS.items():
        sig = fn()
        pcm = (np.clip(sig, -1.0, 1.0) * 32767.0).astype('<i2')
        with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as tmp:
            tmp_path = tmp.name
        import wave
        with wave.open(tmp_path, 'wb') as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(SR)
            w.writeframes(pcm.tobytes())
        mp3_path = os.path.join(OUT_DIR, name + '.mp3')
        encode_mp3(tmp_path, mp3_path)
        os.unlink(tmp_path)
        ms = len(sig) / SR * 1000.0
        size = os.path.getsize(mp3_path)
        print(f'  {name:<18} {ms:6.1f} ms  {size:6d} octets  -> {mp3_path}')
        if size > 12000:
            print('    ATTENTION trop lourd (> 12 Ko) — verifier duree/bitrate', file=sys.stderr)
            ok = False
    print('OK' if ok else 'PROBLEME DE TAILLE', file=sys.stderr)
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
