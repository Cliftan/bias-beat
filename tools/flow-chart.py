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

This generator: band-separated onset features per 16th slot, section-
shaped density targets, motif repetition via bar self-similarity,
contour/hand/balance-aware lane assignment, accent chords, sustain-
based LN conversion. Personal charting tool; not shipped in the game.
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

SECTION_NPB = {  # notes per beat (incl. chord notes), debut/comeback
    'intro':(0.85,1.25),'verse':(1.15,1.75),'pre':(1.05,1.65),
    'chorus':(1.55,2.35),'post':(1.45,2.2),'bridge':(0.85,1.35),
    'breakdown':(0.7,1.1),'build':(1.2,1.9),'rap':(1.35,2.1),
    'dance':(1.4,2.2),'drop':(1.5,2.3),'outro':(0.8,1.2),'final':(1.65,2.5),
}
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

def chart_song(audio_path, meta, difficulty, swing_ms=0):
    """meta: existing chart dict (bpm/offsetMs/sections/durationMs/keys).
    difficulty: 'debut' | 'comeback' | 'encore'. Returns notes list."""
    au = Audio(audio_path)
    bpm, offset, keys = meta['bpm'], meta['offsetMs'], meta['keys']
    beat = 60000/bpm; step = beat/4
    hard = difficulty != 'debut'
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
        score = onset*1.6 + accent*0.55
        if not hard and phase%2==1: score -= 0.85   # debut: 16ths are rare grace
        if hard and phase%2==1: score -= 0.02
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
        v=bar_vec(bar); kind=bar[0]['kind']; best=None;best_sim=0.80
        for ti,(tk,tv,tb) in enumerate(templates):
            if tk!=kind: continue
            sim=float(v@tv)
            if sim>best_sim: best_sim=sim; best=ti
        if best is None:
            templates.append((kind,v,bi)); template_of[bi]=len(templates)-1
        else:
            template_of[bi]=best
    # --- slot selection per bar
    selected={}  # slot i -> slot
    template_slots={}  # template id -> set of in-bar positions
    for bi,bar in enumerate(bars):
        kind=bar[0]['kind']
        npb = SECTION_NPB[kind][1 if hard else 0]*(1.15 if hard else 1.0)*float(np.clip(122/bpm,0.60,1.12))  # cap NPS at high BPM
        energy = np.mean([s['rms'] for s in bar])
        target = npb*4*float(np.clip(0.72+energy*0.55,0.72,1.22))
        # phrase-end breathing: last bar of 4-bar phrase slightly lighter
        if bi%4==3: target*=0.88
        k_notes = max(2, round(target))
        tid=template_of[bi]
        cand=[]
        for pos,s in enumerate(bar):
            sc=s['score']
            if tid in template_slots and pos in template_slots[tid]: sc+=0.35  # motif repeat (humans vary motifs)
            if bi%4==3 and pos>=14: sc-=0.35  # breathing room
            cand.append((sc,pos,s))
        cand.sort(key=lambda x:-x[0])
        chosen=[]; min_gap = 1 if hard else 2
        for sc,pos,s in cand:
            if len(chosen)>=k_notes: break
            if any(abs(pos-c)<min_gap for c in chosen): continue
            # limit 16th runs on hard: max 6 consecutive slots
            run=1; p=pos-1
            cs=set(chosen)
            while p in cs: run+=1; p-=1
            p=pos+1
            while p in cs: run+=1; p+=1
            if hard and run>12: continue
            chosen.append(pos); selected[s['i']]=s
        if tid not in template_slots:
            template_slots[tid]=set(chosen)
    # continuity: fill gaps > 2 beats (8 slots) inside audible song
    sel_idx=sorted(selected)
    for a,b in zip(sel_idx,sel_idx[1:]):
        if b-a>8:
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
            if tid in template_lanes and template_lanes[tid].get(pos)==lane: cost-=0.5
            if cost<best_cost: best_cost=cost;best=lane
        note=dict(time=round(s['t']),lane=best,_slot=s,_t=s['t'])
        notes.append(note); lane_count[best]+=1; last_lane_time[best]=s['t']
        if tid not in template_lanes: template_lanes[tid]={}
        if pos not in template_lanes[tid]: template_lanes[tid][pos]=best
        prev2,prev=prev,note
    # --- chords on true accents
    chord_target = 0.34 if hard else 0.10   # fraction of hit times doubled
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
        if not hard and s['i']%4!=0: continue       # debut: beats only
        if s['fl']<0.35 and s['i']%16!=0: continue  # needs low-end weight
        # partner lane: opposite hand, balanced, no fast jack
        cands=sorted(range(keys),key=lambda l:(hand(l)==hand(n['lane']),lane_count[l]))
        for lane in cands:
            if lane==n['lane']: continue
            if any(abs(t-n['time'])<beat*0.51 for t in lane_times[lane]): continue
            cn=dict(time=n['time'],lane=lane,_slot=s,_chord=True)
            notes.append(cn); lane_times[lane].append(n['time']); lane_count[lane]+=1
            added+=1; break
    notes.sort(key=lambda n:(n['time'],n['lane']))
    # --- LN conversion on sustained energy
    ln_target = 0.36 if hard else 0.28
    by_lane=collections.defaultdict(list)
    for n in notes: by_lane[n['lane']].append(n)
    sustain_rank=sorted(notes,key=lambda n:-n['_slot']['sustain'])
    ln_want=int(len(notes)*ln_target); ln_done=0
    for n in sustain_rank:
        if ln_done>=ln_want: break
        lane_notes=by_lane[n['lane']]
        idx=lane_notes.index(n)
        next_t=lane_notes[idx+1]['time'] if idx+1<len(lane_notes) else n['time']+beat*2
        max_dur=next_t-n['time']-step*0.9
        cap_steps=2 if hard else 3          # short LNs: <=0.5 / <=0.75 beat
        min_steps=1 if hard else 2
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
        n['endTime']=round(n['time']+dur); ln_done+=1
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
            diff='debut' if m['difficultyName'].lower().startswith('debut') else \
                 'encore' if 'encore' in m['difficultyName'].lower() else 'comeback'
            notes=chart_song(f'{HOME}/workspace/user/files/{mp3}',m,diff,swing)
            m=dict(m); m['notes']=notes; m['creator']='Cliftan'
            m['tags']=sorted(set((m.get('tags') or [])+['flow-v2.1']))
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

if __name__=='__main__':
    rebuild()
