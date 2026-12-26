#!/usr/bin/env python3
"""Flow chart generator v2 — human-mapper principles learned from
reference osu!mania sets (IVE - I AM; BABYMONSTER - SHEESH;
IZ*ONE - Secret Story of the Swan; Hearts2Hearts - STYLE),
measured 2026-12-24. Cross-map findings:
  * LN share is style-dependent (Swan rice/chordstream 8-25%, STYLE
    24-37%, SHEESH 30-67%, I AM 36-74%) — target a middle range
    (~28% debut / ~36% hard), short LNs (median 0.25-0.66 beat on
    hard diffs), releases on beat/eighth, low LN-overlap.
  * Density: Easy 2.6-3.0 NPS, Normal 4.1-5.1, Hard 5.9-8.2.
    Comeback sits between Normal and Hard.
  * Exact bar-motif repetition is rare outside I AM low diffs;
    humans vary motifs. Kiai density only ~1.1-1.4x non-kiai.
  * 16th streams/bursts are normal on Hard (max 11-14 notes/sec);
    occasional fast same-lane repeats occur in chordstream styles.
  * Later examples (2026-12-24): aespa - Supernova (Miaurichesu,
    MWC24 rice/tech-dump) is a tournament outlier — Easy 3.4 /
    Normal 6.6 / Hard 10.5 / Armageddon 14.5 NPS, LN ~0% on Hard+,
    triplet+32nd subdivisions; do NOT calibrate pop charts to it.
    TWS - Oh Mymy : 7s (Sani_, 73 BPM intro -> 109 BPM main, SV
    1.49x intro scroll compensation) fits the corpus tiers
    (2.6/4.2/5.1/6.8 NPS, LN 17-32%). Neither revealed a material
    generator gap; Clifton's 6 charts were left untouched.
Original I AM findings:

  * Continuous flow: almost no gaps >1 beat outside breaks; density
    curve follows section energy (chorus ~2x verse), never flat.
  * Long notes are structural, not decoration: 36-74% of notes in the
    reference (short LNs, rice+LN overlap), vs ~10% in our old charts.
  * Chords scale with difficulty (Beginner ~0%, Normal/Hard ~33% of
    hit times are doubles) and sit on true accents.
  * Lane balance ~25% per lane, hands alternate (same-hand 16-18% on
    low diffs), fast jacks ~0 even at Hard density.
  * Repeated musical phrases reuse pattern motifs; lanes follow
    melodic contour instead of a random walk.
  * Difficulty = more layers followed (vocal -> +drums -> +16ths),
    not the same chart sped up.

Clifton playtest calibration (2026-12-26): ENHYPEN - Bloody
Paradise is his reference "good map"; the first six starter maps
(Hype Boy / LOVE DIVE / Dynamite / What is Love? / ANTIFRAGILE /
God's Menu) are the ones he dislikes. Measured differences
(Comeback unless noted) — NPS, LN share (36%) and chord share
(~32%) are IDENTICAL by construction, so they are not the reason:
  * Section contrast: Bloody chorus/verse density 1.58x (Spotlight
    1.86x, Debut 1.61x) vs first-six Comeback 1.05-1.21x (avg 1.11).
    First maps feel flat: verses charted almost as dense as choruses.
    -> SECTION_NPB spread widened (chorus/verse ~1.7x), energy
    factor narrowed so loud verses cannot saturate to chorus level.
  * Eighth-note groove vs forced 16ths: Bloody 130 BPM, 33% of
    intervals are 16ths, 53% eighths. Low-BPM first maps hit the
    same NPS target by stuffing 16ths (Hype Boy 100 BPM 50%,
    ANTIFRAGILE 105 BPM 50%, LOVE DIVE 118 BPM 50%) — busy/fiddly
    instead of groovy. -> BPM compensation capped ~1.02 (accept
    lower NPS at low BPM; chart the eighth groove), 16th penalty
    raised, max stream run 12 -> 8 slots.
  * Length/fatigue: Bloody 2:11 / 762 Comeback notes vs first-six
    avg 3:10 / 1071 notes. Short + chorus-first (hook at 0:09,
    breakdown + post-chorus variety) beats long uniform charts.
    Prefer short songs / short cuts; taper phrase-end bars harder.
  * Onset alignment: Bloody note heads sit on stronger audio
    onsets (95.8/89.0/74.3% by tier vs first-six avg
    84.8/78.5/69.1%). Percussive songs chart better; weight onset
    score higher vs grid accent. Breathing gaps >1 beat: Bloody
    Comeback 2.8% of intervals vs first-six 0.96% — leave holes.
  * Motif repetition: Bloody Debut/Spotlight bar-pattern similarity
    0.67/0.64 vs first-six 0.65/0.56. -> motif bonuses raised.
  * Short structural LNs are FINE for Clifton in this style: Bloody
    has 36% short (median 0.5 beat) holds incl. paired holds and
    he likes it. His "sliders seem off" complaint was about
    uniform half-beat holds in vocal-flow charts (Lit Pop), where
    sparse long phrase-end sustains + complex singles apply
    instead. Do not globally cut LN share; match LN style to song
    type (percussive eighth-groove = short structural LNs;
    vocal-led = sparse long sustains, same set all tiers).
  * Sweet spot so far: ~125-135 BPM, ~2:00-2:30, strong section
    contrast, eighth-based patterns with 16th bursts only in
    choruses. Magnetic (131 BPM) shares most Bloody traits.

Supersonic calibration (2026-12-26): Clifton supplied an external
fromis_9 - Supersonic set (140 BPM, 2:54) and asked to keep what
beat our maps. Measured Comeback unless noted: chorus/verse
contrast 1.63x (Debut/Spotlight ~1.97/1.99x), 66% eighth / 25%
16th intervals, chorus-to-chorus motif similarity 0.57, sparse
intro (0.86 NPS) and bridge (2.33 NPS), onset alignment 92%
(Debut 97%), zero jacks, ~25% lane balance, and the SAME 6 long
(1-2 beat) phrase-end holds at every tier with no pairs and no
notes underneath. Future targets (QUALITY_TARGETS): contrast
1.6-2.0x, eighth intervals >=65% on bright/groove songs, motif
similarity >=0.55, onset alignment >=92%, breathing intro/bridge,
and nested difficulties (seed a harder tier from the easier chart
with --seed-from so patterns build instead of being redrawn; the
Supersonic set only kept ~35-44% of easier notes upward, which is
the part NOT to copy). Bright/vocal songs use --ln-style bright:
a small fixed set of long phrase-end holds, same count/length
rules at every tier; percussive songs keep short structural LNs.

Tiers (v2.2): Debut / Spotlight / Comeback (+ Encore = Comeback
params). Spotlight is the middle tier, added 2026-12-24 at Clifton's
request so sets are not just easy/hard. Corpus rationale: human
Normal diffs measured 4.1-5.1 NPS with chords on ~33% of hit times
at the top of that band (I AM Normal/Hard) and LN share in the
24-37% range (STYLE) — Spotlight sits at the low end of human
Normal: ~4.0-4.4 NPS, ~20% chord hit-times (between Debut ~10%
and Comeback ~34%), ~32% LN (between 28% and 36%), 16ths allowed
but penalised (short bursts, max 6 consecutive slots) instead of
Debut's near-ban or Comeback's free streams. Game rating target
~5.0-6.0 (aim ~5.5), vs Debut ~3.5 and Comeback ~7.5. Low-BPM
songs get a slightly stronger BPM compensation so a 95 BPM song
does not collapse toward Debut density. Calibrated 2026-12-24 on
LOVE DIVE (118 BPM), Super (137), Girls Never Die (95); see TIERS.

This generator: band-separated onset features per 16th slot, section-
shaped density targets, motif repetition via bar self-similarity,
contour/hand/balance-aware lane assignment, accent chords, sustain-
based LN conversion. Personal charting tool; not shipped in the game.

CLI (single chart; no args = legacy rebuild of the 6 starter sets):
  python3 tools/flow-chart.py --tier spotlight --audio song.mp3 \
      --bpm 118 --offset-ms 366 --title "LOVE DIVE" --artist IVE \
      --sections "0:Intro,8502:Verse,41044:Chorus" \
      --out "IVE - LOVE DIVE _Spotlight_.biasbeat"
  ...or inherit bpm/offset/sections/title/artist/duration from an
  existing chart of the same song:
  python3 tools/flow-chart.py --tier spotlight --audio song.mp3 \
      --meta-from "IVE - LOVE DIVE _Comeback_.biasbeat" --out out.biasbeat
Prints notes/NPS/LN%/chord%/game-rating for the generated chart.
"""
import subprocess, json, zipfile, os, math, collections, sys
import numpy as np

SR = 22050
HOP = 256
WIN = 1024

def decode(path):
    raw = subprocess.run(['ffmpeg','-v','error','-i',path,'-ac','1','-ar',str(SR),
                          '-f','f32le','-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).copy()

class Audio:
    def __init__(self, path):
        y = decode(path)
        self.dur_ms = len(y)/SR*1000
        n = 1 + max(0,(len(y)-WIN)//HOP)
        frames = np.lib.stride_tricks.as_strided(
            y, shape=(n,WIN), strides=(y.strides[0]*HOP, y.strides[0])).copy()
        frames *= np.hanning(WIN)
        mag = np.abs(np.fft.rfft(frames, axis=1))
        freqs = np.fft.rfftfreq(WIN, 1/SR)
        self.times = (np.arange(n)*HOP + WIN/2)/SR*1000
        logmag = np.log1p(mag*8)
        flux = np.maximum(0, np.diff(logmag, axis=0, prepend=logmag[:1]))
        def band(lo,hi,src):
            m=(freqs>=lo)&(freqs<hi)
            return src[:,m].mean(axis=1)
        self.flux = {}
        for name,(lo,hi) in dict(low=(20,180),mid=(180,2500),high=(4000,10000)).items():
            f = band(lo,hi,flux)
            self.flux[name] = f/np.percentile(f,99)
        self.mag_mid = band(180,2500,logmag)
        self.rms = np.sqrt((frames**2).mean(axis=1))
        self.rms /= np.percentile(self.rms,99)
        m=(freqs>=180)&(freqs<4000)
        cent = (mag[:,m]*np.log(freqs[m])).sum(1)/np.maximum(1e-9,mag[:,m].sum(1))
        # smooth centroid ~120ms
        k=11; cent=np.convolve(cent, np.ones(k)/k, mode='same')
        lo,hi=np.percentile(cent,15),np.percentile(cent,85)
        self.contour = np.clip((cent-lo)/max(1e-9,hi-lo),0,1)
    def at(self, arr, t_ms, win=(-25,65)):
        i0=np.searchsorted(self.times,t_ms+win[0]); i1=np.searchsorted(self.times,t_ms+win[1])
        if i1<=i0: i1=i0+1
        return float(arr[i0:i1].max()) if i0<len(arr) else 0.0
    def mean_at(self, arr, t0, t1):
        i0=np.searchsorted(self.times,t0); i1=np.searchsorted(self.times,t1)
        return float(arr[i0:i1].mean()) if i1>i0 else 0.0

SECTION_NPB = {  # notes per beat (incl. chord notes): debut/spotlight/comeback
    # spotlight column ~= midpoint of debut and effective comeback
    # (comeback column x1.15 via TIERS npb_mult), tuned 2026-12-24.
    # Spread widened 2026-12-26 (Bloody Paradise calibration):
    # chorus/verse ratio ~1.65-1.7x so verses breathe and choruses
    # pay off; first-six maps measured only ~1.1x and felt flat.
    'intro':(0.25,0.35,0.40),'verse':(0.90,1.15,1.25),'pre':(0.85,1.10,1.20),
    'chorus':(1.75,2.40,2.65),'post':(1.55,2.15,2.35),'bridge':(0.45,0.65,0.75),
    'breakdown':(0.60,0.85,0.95),'build':(1.15,1.60,1.80),'rap':(1.20,1.70,1.90),
    'dance':(1.45,2.05,2.25),'drop':(1.55,2.15,2.35),'outro':(0.35,0.50,0.60),
    'final':(1.75,2.40,2.60),
}
# Per-tier parameters. debut/comeback values reproduce v2.1 exactly;
# encore is an alias for comeback. spotlight is the middle tier:
# human-Normal-low density, selective 16ths, ~20% chords, ~32% LN.
TIERS = {
    # bpm_hi capped ~1.02 (2026-12-26): at low BPM accept lower NPS
    # and chart the eighth-note groove instead of forcing 16ths to
    # hit a constant NPS target (Hype Boy/ANTIFRAGILE lesson).
    'debut': dict(npb_col=0, npb_mult=1.0, bpm_ref=122, bpm_lo=0.60, bpm_hi=1.02,
                  sixteenth_penalty=0.85, min_gap=2, max_run=99,
                  chord_target=0.10, chord_beats_only=True, chord_fl_min=0.35,
                  ln_target=0.28, ln_cap_steps=3, ln_min_steps=2),
    'spotlight': dict(npb_col=1, npb_mult=0.95, bpm_ref=126, bpm_lo=0.62, bpm_hi=1.05,
                  sixteenth_penalty=0.65, min_gap=1, max_run=5,
                  chord_target=0.20, chord_beats_only=False, chord_fl_min=0.28,
                  ln_target=0.32, ln_cap_steps=2, ln_min_steps=1),
    'comeback': dict(npb_col=2, npb_mult=1.15, bpm_ref=122, bpm_lo=0.60, bpm_hi=1.02,
                  sixteenth_penalty=0.55, min_gap=1, max_run=8,
                  chord_target=0.34, chord_beats_only=False, chord_fl_min=0.35,
                  ln_target=0.36, ln_cap_steps=2, ln_min_steps=1),
}
TIERS['encore'] = TIERS['comeback']
# Supersonic/Bloody quality targets for bright groove/pop charts.
# Audit finished sets against these; feel/playtest still wins.
QUALITY_TARGETS = dict(
    contrast_chorus_verse=(1.6, 2.0),   # chorus NPS / verse NPS
    eighth_interval_share_min=0.65,      # bright/groove songs
    motif_chorus_similarity_min=0.55,    # repeated chorus recognizability
    onset_alignment_min=0.92,            # note heads within +/-40 ms
    intro_bridge_breathing=True,         # sparse intro/bridge, gaps kept
    bright_hold_count_per_3min=6,        # same sparse long holds, all tiers
    nested_difficulty_seed=True,         # harder tier seeds from easier
)
LAYER = {  # low/mid/high weights by section kind
    'verse':(0.7,1.2,0.5),'pre':(0.8,1.1,0.6),'chorus':(1.1,1.1,0.7),
    'post':(1.0,1.0,0.8),'rap':(1.2,0.8,0.9),'dance':(1.3,0.7,0.9),
    'drop':(1.3,0.8,0.9),'bridge':(0.6,1.2,0.4),'intro':(0.7,1.1,0.5),
    'outro':(0.7,1.1,0.5),'breakdown':(0.8,1.0,0.6),'build':(1.0,0.9,0.9),
    'final':(1.1,1.1,0.7),
}
def section_kind(label):
    l=label.lower()
    if 'final' in l: return 'final'
    if 'post' in l: return 'post'
    if 'pre' in l: return 'pre'
    if 'chorus' in l: return 'chorus'
    for k in ('intro','verse','bridge','breakdown','build','rap','dance','drop','outro'):
        if k in l: return k
    return 'verse'

def chart_song(audio_path, meta, difficulty, swing_ms=0, ln_style='percussive', seed_notes=None):
    """meta: existing chart dict (bpm/offsetMs/sections/durationMs/keys).
    difficulty: 'debut' | 'spotlight' | 'comeback' | 'encore'.
    Returns notes list."""
    tier = TIERS[difficulty.lower()]
    au = Audio(audio_path)
    bpm, offset, keys = meta['bpm'], meta['offsetMs'], meta['keys']
    beat = 60000/bpm; step = beat/4
    sections = sorted(meta.get('sections') or [{'time':0,'label':'Verse'}], key=lambda s:s['time'])
    def kind_at(t):
        k='intro'
        for s in sections:
            if t>=s['time']: k=section_kind(s['label'])
        return k
    # audible end: last time rms stays meaningful
    above = np.where(au.rms>0.06)[0]
    end_ms = min(meta['durationMs'], au.times[above[-1]]+beat if len(above) else meta['durationMs'])
    # slot grid
    first = offset
    n_slots = int((end_ms-first)//step)
    slots=[]
    for i in range(n_slots):
        t = first + i*step
        if swing_ms and i%4==3: t += swing_ms
        kind = kind_at(t)
        lw,mw,hw = LAYER[kind]
        fl = au.at(au.flux['low'],t); fm=au.at(au.flux['mid'],t); fh=au.at(au.flux['high'],t)
        onset = lw*fl+mw*fm+hw*fh
        phase=i%4
        accent = [1.0,0.25,0.55,0.3][phase] + (0.35 if i%16==0 else 0)
        score = onset*2.05 + accent*0.40  # onset-first; target >=92% alignment (Supersonic)
        if phase%2==1: score -= tier['sixteenth_penalty'] + (0.70 if ln_style=='bright' else 0)  # bright groove: eighth >=65% target
        slots.append(dict(i=i,t=t,kind=kind,score=score,fl=fl,fm=fm,fh=fh,
                          onset=onset,rms=au.mean_at(au.rms,t,t+step),
                          contour=au.at(au.contour,t,(0,80)),
                          sustain=au.mean_at(au.mag_mid,t+60,t+60+beat*0.75)))
    bars=[slots[i:i+16] for i in range(0,len(slots)-15,16)]
    # --- motif clusters: similar bars (same kind) share templates
    def bar_vec(bar):
        v=np.array([s['fl']+s['fm'] for s in bar]); return v/(np.linalg.norm(v)+1e-9)
    template_of={}; templates=[]  # (kind, vec, bar_index)
    for bi,bar in enumerate(bars):
        v=bar_vec(bar); kind=bar[0]['kind']; best=None;best_sim=0.76  # cluster repeated choruses for motif >=0.55
        for ti,(tk,tv,tb) in enumerate(templates):
            if tk!=kind: continue
            sim=float(v@tv)
            if sim>best_sim: best_sim=sim; best=ti
        if best is None:
            templates.append((kind,v,bi)); template_of[bi]=len(templates)-1
        else:
            template_of[bi]=best
    # --- nested difficulties: seed harder tier from easier chart notes
    seed_slots=set(); seed_lanes={}; seed_holds=[sn for sn in (seed_notes or []) if sn.get('endTime')]
    for sn in (seed_notes or []):
        si=round((sn['time']-first)/step)
        if 0 <= si < n_slots:
            seed_slots.add(si); seed_lanes[si]=sn['lane']
    # --- slot selection per bar
    selected={}  # slot i -> slot
    template_slots={}  # template id -> set of in-bar positions
    for bi,bar in enumerate(bars):
        kind=bar[0]['kind']
        npb = SECTION_NPB[kind][tier['npb_col']]*tier['npb_mult']*float(np.clip(tier['bpm_ref']/bpm,tier['bpm_lo'],tier['bpm_hi']))  # cap NPS at high BPM
        energy = np.mean([s['rms'] for s in bar])
        target = npb*4*float(np.clip(0.78+energy*0.35,0.78,1.12))  # narrow: loud verses must not saturate to chorus density
        # phrase-end breathing: last bar of 4-bar phrase slightly lighter
        if bi%4==3: target*=0.78  # phrase-end breathing (Bloody/Supersonic gaps)
        k_notes = max(1 if kind in ('intro','bridge','breakdown','outro') else 2, round(target))
        tid=template_of[bi]
        cand=[]
        for pos,s in enumerate(bar):
            sc=s['score']
            if tid in template_slots and pos in template_slots[tid]: sc+=0.70  # motif repeat (target chorus similarity >=0.55)
            if s['i'] in seed_slots: sc+=2.50  # nested: keep easier-tier pattern
            if bi%4==3 and pos>=14: sc-=0.35  # breathing room
            cand.append((sc,pos,s))
        cand.sort(key=lambda x:-x[0])
        chosen=[]; min_gap = tier['min_gap']
        for sc,pos,s in cand:
            if len(chosen)>=k_notes: break
            if any(abs(pos-c)<min_gap for c in chosen): continue
            # limit consecutive-slot runs (spotlight bursts stay short)
            run=1; p=pos-1
            cs=set(chosen)
            while p in cs: run+=1; p-=1
            p=pos+1
            while p in cs: run+=1; p+=1
            if run>tier['max_run']: continue
            chosen.append(pos); selected[s['i']]=s
        if tid not in template_slots:
            template_slots[tid]=set(chosen)
    # continuity: fill gaps > 2 beats (8 slots) inside audible song
    sel_idx=sorted(selected)
    for a,b in zip(sel_idx,sel_idx[1:]):
        # Keep intro/bridge/breakdown/outro breathing gaps; only repair
        # long holes inside dense sections.
        if b-a>12 and slots[a]['kind'] not in ('intro','bridge','breakdown','outro'):
            mid=[slots[i] for i in range(a+2,b-1)]
            if mid:
                s=max(mid,key=lambda x:x['score']); selected[s['i']]=s
    ordered=[selected[i] for i in sorted(selected)]
    # --- lane assignment
    notes=[]; lane_count=collections.Counter(); last_lane_time={}
    template_lanes={}  # tid -> {pos: lane}
    prev=None; prev2=None
    def hand(l): return 0 if l<keys/2 else 1
    for s in ordered:
        bi=s['i']//16; pos=s['i']%16; tid=template_of.get(bi)
        target_lane=s['contour']*(keys-1)
        best=None;best_cost=1e9
        for lane in range(keys):
            cost=abs(lane-target_lane)*0.40
            cost-= (max(lane_count.values() or [0])-lane_count[lane])*0.030  # balance
            if lane in last_lane_time:
                ldt=s['t']-last_lane_time[lane]
                if ldt<beat*0.51: cost+=3.2
                elif ldt<beat*1.01: cost+=2.2
            if prev is not None:
                dt=s['t']-prev['_t']
                if lane==prev['lane']:
                    if dt<beat*0.51: cost+=3.2   # fast jack: rare, not forbidden
                    elif dt<beat*1.01: cost+=2.6
                    else: cost+=0.15             # anchor repeat is fine
                if hand(lane)==hand(prev['lane']) and dt<beat*1.01: cost+=0.95
                elif hand(lane)==hand(prev['lane']) and dt<beat*2.01: cost+=0.30
                if prev2 is not None:
                    a,b=prev2['lane'],prev['lane']
                    if b-a==1 and lane-b==1: cost-=0.55  # stair up
                    if b-a==-1 and lane-b==-1: cost-=0.55
                    if lane==a and lane!=b: cost+=0.30   # avoid mechanical ABAB trills
            if tid in template_lanes and template_lanes[tid].get(pos)==lane: cost-=0.85  # motif lane repeat
            if s['i'] in seed_lanes and seed_lanes[s['i']]==lane: cost-=1.20  # nested lane
            if cost<best_cost: best_cost=cost;best=lane
        note=dict(time=round(s['t']),lane=best,_slot=s,_t=s['t'])
        notes.append(note); lane_count[best]+=1; last_lane_time[best]=s['t']
        if tid not in template_lanes: template_lanes[tid]={}
        if pos not in template_lanes[tid]: template_lanes[tid][pos]=best
        prev2,prev=prev,note
    # --- chords on true accents
    chord_target = tier['chord_target']   # fraction of hit times doubled
    accents=sorted(notes,key=lambda n:-(n['_slot']['fl']*1.4+n['_slot']['onset']
                    +(0.8 if n['_slot']['i']%16==0 else 0.4 if n['_slot']['i']%4==0 else -0.6)))
    want=int(len(notes)*chord_target/(1-chord_target*0)) # approx additions
    added=0; by_time={n['time']:n for n in notes}
    lane_times=collections.defaultdict(list)
    for n in notes: lane_times[n['lane']].append(n['time'])
    for n in accents:
        if added>=want: break
        s=n['_slot']
        if s['i']%2==1: continue                    # accents on beat/eighth
        if tier['chord_beats_only'] and s['i']%4!=0: continue  # debut: beats only
        if s['fl']<tier['chord_fl_min'] and s['i']%16!=0: continue  # needs low-end weight
        # partner lane: opposite hand, balanced, no fast jack
        cands=sorted(range(keys),key=lambda l:(hand(l)==hand(n['lane']),lane_count[l]))
        for lane in cands:
            if lane==n['lane']: continue
            if any(abs(t-n['time'])<beat*0.51 for t in lane_times[lane]): continue
            cn=dict(time=n['time'],lane=lane,_slot=s,_chord=True)
            notes.append(cn); lane_times[lane].append(n['time']); lane_count[lane]+=1
            added+=1; break
    notes.sort(key=lambda n:(n['time'],n['lane']))
    if ln_style=='bright' and seed_holds:
        # Same sparse long hold set at every tier: carry seed holds
        # exactly, clearing any notes underneath them.
        kept=[]
        for n in notes:
            if any(h['time'] < n['time'] < h['endTime'] for h in seed_holds): continue
            if any(n['time']==h['time'] and n['lane']==h['lane'] for h in seed_holds): continue
            kept.append(n)
        for h in seed_holds:
            kept.append(dict(time=h['time'],lane=h['lane'],endTime=h['endTime'],
                             _slot=min(slots,key=lambda x:abs(x['t']-h['time']))))
        notes=sorted(kept,key=lambda n:(n['time'],n['lane']))
        for n in notes: n.pop('_slot',None); n.pop('_chord',None); n.pop('_t',None)
        return notes
    # --- LN conversion on sustained energy
    bright = (ln_style == 'bright')
    ln_target = tier['ln_target']
    by_lane=collections.defaultdict(list)
    for n in notes: by_lane[n['lane']].append(n)
    sustain_rank=sorted(notes,key=lambda n:-n['_slot']['sustain'])
    ln_want=(max(4, round(meta['durationMs']/30000)) if bright else int(len(notes)*ln_target)); ln_done=0
    ln_times=set(); ln_lanes=collections.Counter()
    for n in sustain_rank:
        if ln_done>=ln_want: break
        if bright and n['time'] in ln_times: continue  # no paired holds
        if bright and n['_slot']['kind']=='intro': continue
        if bright and any(abs(n['time']-t)<10000 for t in ln_times): continue  # spread phrase-end holds
        if bright and ln_lanes[n['lane']]>=2: continue  # lane-diverse holds
        lane_notes=by_lane[n['lane']]
        idx=lane_notes.index(n)
        next_t=lane_notes[idx+1]['time'] if idx+1<len(lane_notes) else n['time']+beat*2
        max_dur=next_t-n['time']-step*0.9
        cap_steps=8 if bright else tier['ln_cap_steps']  # bright: 1-2 beat holds
        min_steps=4 if bright else tier['ln_min_steps']
        # prefer release landing on beat/eighth (even 16th phase)
        dur=None
        for cand_steps in range(cap_steps,min_steps-1,-1):
            if cand_steps*step>max_dur: continue
            if (n['_slot']['i']+cand_steps)%2==0:
                dur=cand_steps*step; break
        if dur is None:
            for cand_steps in range(cap_steps,min_steps-1,-1):
                if cand_steps*step<=max_dur:
                    dur=cand_steps*step; break
        if dur is None: continue
        n['endTime']=round(n['time']+dur); ln_done+=1; ln_times.add(n['time']); ln_lanes[n['lane']]+=1
    if bright:
        holds=[n for n in notes if n.get('endTime')]
        notes=[n for n in notes if n.get('endTime') or
               not any(h['time'] < n['time'] < h['endTime'] for h in holds)]
    for n in notes:
        n.pop('_slot',None); n.pop('_chord',None); n.pop('_t',None)
    return notes

SONGS=[
    ('NewJeans_-_Hype_Boy__SPOTISAVER.mp3','NewJeans-Hype-Boy.biasbeatset',55),
    ('IVE_-_LOVE_DIVE__SPOTISAVER.mp3','IVE-LOVE-DIVE.biasbeatset',0),
    ('BTS_-_Dynamite__SPOTISAVER.mp3','BTS-Dynamite.biasbeatset',0),
    ('TWICE_-_What_is_Love__SPOTISAVER.mp3','TWICE-What-is-Love.biasbeatset',0),
    ('LE_SSERAFIM_-_ANTIFRAGILE__SPOTISAVER.mp3','LE-SSERAFIM-ANTIFRAGILE.biasbeatset',0),
    ('Stray_Kids_-_God_s_Menu__SPOTISAVER.mp3','Stray-Kids-Gods-Menu.biasbeatset',0),
]
HOME=os.path.expanduser('~')

def rebuild():
    for mp3,pkg_name,swing in SONGS:
        pkg_path=f'{HOME}/workspace/your_files/bias-beat/{pkg_name}'
        z=zipfile.ZipFile(pkg_path)
        charts=[]; audio_name=None; bg=None
        for name in z.namelist():
            if name.endswith('.biasbeat'):
                charts.append((name,json.loads(z.read(name))))
            elif name.lower().endswith(('.mp3','.ogg','.wav','.m4a')):
                audio_name=name; audio=z.read(name)
            elif name.lower().endswith(('.jpg','.png')):
                bg=(name,z.read(name))
        out={}
        for name,data in charts:
            m=data['map']
            dn=m['difficultyName'].lower()
            diff='debut' if dn.startswith('debut') else \
                 'spotlight' if 'spotlight' in dn else \
                 'encore' if 'encore' in dn else 'comeback'
            notes=chart_song(f'{HOME}/workspace/user/files/{mp3}',m,diff,swing)
            m=dict(m); m['notes']=notes; m['creator']='Cliftan'
            m['tags']=sorted(set((m.get('tags') or [])+
                                 ['flow-v2.2' if diff=='spotlight' else 'flow-v2.1']))
            if m.get('audio',{}).get('type')=='file':
                m['audio']={'type':'file','fileName':audio_name}
            data=dict(data); data['map']=m
            out[name]=json.dumps(data,indent=2).encode()
            print(pkg_name,m['difficultyName'],len(notes),'notes',
                  sum(1 for n in notes if n.get('endTime')),'LN')
        manifest={'format':'biasbeat-set','version':1,'exportedBy':'Bias Beat',
                  'title':charts[0][1]['map']['title'],'artist':charts[0][1]['map']['artist'],
                  'charts':list(out),'audio':audio_name,
                  'background':bg[0] if bg else None}
        tmp=pkg_path+'.tmp'
        with zipfile.ZipFile(tmp,'w',zipfile.ZIP_DEFLATED) as zo:
            for name,b in out.items(): zo.writestr(name,b)
            zo.writestr(audio_name,audio)
            if bg: zo.writestr(bg[0],bg[1])
            zo.writestr('manifest.json',json.dumps(manifest,indent=2))
        os.replace(tmp,pkg_path)

def chart_stats(notes, duration_ms):
    """Same formula as the game (src/core/logic.js difficulty())."""
    if not notes: return dict(notes=0,nps=0,ln_pct=0,chord_pct=0,rating=0)
    span_ms=max(1000,(duration_ms or notes[-1]['time'])-notes[0]['time'])
    nps=len(notes)/(span_ms/1000)
    times=collections.Counter(n['time'] for n in notes)
    chord_ratio=sum(c-1 for c in times.values() if c>1)/len(notes)
    chord_pct=100*sum(1 for c in times.values() if c>1)/len(times)
    ln_pct=100*sum(1 for n in notes if n.get('endTime'))/len(notes)
    rating=min(12,max(0,nps*1.15+chord_ratio*2.2+(ln_pct/100)*0.8))
    return dict(notes=len(notes),nps=round(nps,2),ln_pct=round(ln_pct,1),
                chord_pct=round(chord_pct,1),rating=round(rating,2))

def probe_duration_ms(path):
    out=subprocess.run(['ffprobe','-v','error','-show_entries','format=duration',
                        '-of','csv=p=0',path],capture_output=True,text=True,check=True).stdout
    return round(float(out.strip())*1000)

def parse_sections(spec):
    """'0:Intro,8502:Verse' or a JSON list of {time,label}."""
    spec=spec.strip()
    if spec.startswith('['): return json.loads(spec)
    sections=[]
    for part in spec.split(','):
        t,label=part.split(':',1)
        sections.append({'time':int(t),'label':label.strip()})
    return sections

def cli(argv):
    import argparse, uuid
    ap=argparse.ArgumentParser(description='Generate one Bias Beat chart (flow v2.2). '
                               'No arguments = legacy rebuild of the 6 starter sets.')
    ap.add_argument('--tier',required=True,choices=sorted(TIERS),
                    help='debut | spotlight | comeback | encore')
    ap.add_argument('--audio',required=True,help='audio file path (mp3/ogg/wav/m4a)')
    ap.add_argument('--out',required=True,help='output .biasbeat chart path')
    ap.add_argument('--meta-from',help='existing .biasbeat chart to inherit '
                    'bpm/offset/sections/title/artist/duration/keys from')
    ap.add_argument('--bpm',type=float); ap.add_argument('--offset-ms',type=int)
    ap.add_argument('--duration-ms',type=int); ap.add_argument('--keys',type=int)
    ap.add_argument('--title'); ap.add_argument('--artist')
    ap.add_argument('--sections',help='"0:Intro,8502:Verse,..." or JSON list')
    ap.add_argument('--swing-ms',type=int,default=0)
    ap.add_argument('--ln-style',choices=['percussive','bright'],default='percussive',
                    help='bright = same sparse long phrase-end holds at every tier')
    ap.add_argument('--seed-from',help='easier .biasbeat chart to nest this tier from')
    ap.add_argument('--creator',default='Cliftan'); ap.add_argument('--genre',default='K-Pop')
    ap.add_argument('--audio-file-name',help='fileName stored in chart '
                    '(default: basename of --audio)')
    a=ap.parse_args(argv)
    meta={}
    if a.meta_from:
        with open(a.meta_from) as f: meta=dict(json.load(f)['map'])
    for key,val in [('bpm',a.bpm),('offsetMs',a.offset_ms),('durationMs',a.duration_ms),
                    ('keys',a.keys),('title',a.title),('artist',a.artist)]:
        if val is not None: meta[key]=val
    if a.sections: meta['sections']=parse_sections(a.sections)
    missing=[k for k in ('bpm','offsetMs','title','artist') if meta.get(k) is None]
    if missing: ap.error('missing %s (pass flags or --meta-from)'%', '.join(missing))
    meta.setdefault('keys',4)
    if not meta.get('durationMs'): meta['durationMs']=probe_duration_ms(a.audio)
    meta.setdefault('sections',[{'time':0,'label':'Verse'}])
    seed_notes=None
    if a.seed_from:
        with open(a.seed_from) as f: seed_notes=json.load(f)['map']['notes']
    notes=chart_song(a.audio,meta,a.tier,a.swing_ms,ln_style=a.ln_style,seed_notes=seed_notes)
    chart={'format':'biasbeat-map','version':1,'exportedBy':'Bias Beat','map':{
        'id':'map-'+uuid.uuid4().hex[:12],
        'title':meta['title'],'artist':meta['artist'],'creator':a.creator,
        'difficultyName':a.tier.capitalize(),'genre':meta.get('genre',a.genre),
        'tags':sorted(set((meta.get('tags') or [])+
                          ['flow-v2.2' if a.tier=='spotlight' else 'flow-v2.1',
                           'onset-charted'])),
        'keys':meta['keys'],'bpm':meta['bpm'],'offsetMs':meta['offsetMs'],
        'durationMs':meta['durationMs'],
        'audio':{'type':'file','fileName':a.audio_file_name or os.path.basename(a.audio)},
        'sections':meta['sections'],'lyrics':meta.get('lyrics',[]),
        'source':'custom','notes':notes}}
    if meta.get('background'): chart['map']['background']=meta['background']
    if meta.get('accentTheme'): chart['map']['accentTheme']=meta['accentTheme']
    with open(a.out,'w') as f: json.dump(chart,f,indent=2)
    st=chart_stats(notes,meta['durationMs'])
    print(f"{a.out}: {a.tier} {st['notes']} notes, {st['nps']} NPS, "
          f"LN {st['ln_pct']}%, chords {st['chord_pct']}% of hit times, "
          f"rating {st['rating']}")
    return st

if __name__=='__main__':
    if len(sys.argv)>1: cli(sys.argv[1:])
    else: rebuild()
