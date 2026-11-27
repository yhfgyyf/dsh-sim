"""Choreography for Xixi. Notice beats use the clock of each recorded line."""
from figurine_contact import TURN_PIVOT, arm_motion, leg_tracks
from dataclasses import dataclass
import math
from pathlib import Path
import subprocess
import numpy as np
from scipy.interpolate import PchipInterpolator, CubicHermiteSpline
from scipy.spatial.transform import Rotation


@dataclass(frozen=True)
class Pose:
    # head pitch/yaw/roll, shoulder lifts (outward), elbow flex (towards viewer)
    look: tuple = (0, 0, 0)
    lift: tuple = (0, 0)
    fold: tuple = (0, 0)
    lean: float = 0       # weight transfer in degrees
    rise: float = 0       # body displacement in model units
    feet: tuple = (0, 0)  # lift one heel or tuck both legs for a hop
    prop: float = 0       # how far to open, turn or offer the held prop


# Silhouette poses shared by the performances. Each line has its own sequence,
# pacing, hand accents and release. Left/right are as seen in the desktop window.
poses = {
    'rest': Pose(),
    'listen': Pose((4,-12,13),(18,24),(15,48),-6,-.025),
    'peek': Pose((11,24,-12),(32,72),(13,37),12,-.052,(14,0),.46),
    'focus': Pose((8,13,-8),(9,94),(20,28),7,-.038,(9,0),.78),
    'far': Pose((-8,-23,9),(40,102),(10,18),-10,.026,(0,17),.98),
    'trace': Pose((12,-16,6),(16,64),(22,42),-7,-.042,(0,8),.25),
    'offer': Pose((0,8,-7),(42,48),(56,28),4,.018,(8,0),.75),
    'invite': Pose((-5,-12,9),(82,48),(12,34),-8,.018,(0,18),.76),
    'surprise': Pose((-12,5,-15),(58,52),(50,44),8,.044,(15,9),.22),
    'leftCard': Pose((9,-25,9),(80,28),(32,28),-10,-.014,(0,12),.86),
    'rightCard': Pose((8,23,-10),(31,79),(27,36),10,-.022,(12,0),.15),
    'lineUp': Pose((14,0,1),(57,57),(37,37),0,-.042,(2,2),.50),
    'weighLeft': Pose((4,-20,14),(65,38),(55,12),-8,.014,(0,16),.73),
    'weighRight': Pose((5,20,-12),(40,66),(14,53),8,.014,(15,0),.27),
    'startRace': Pose((8,-13,6),(30,52),(60,16),-11,-.070,(2,18),.35),
    'dashLeft': Pose((-5,-20,7),(95,24),(13,54),-13,.038,(0,29),.91),
    'dashRight': Pose((-3,19,-9),(24,99),(55,12),12,.038,(26,0),.10),
    'crouch': Pose((10,0,3),(18,26),(42,40),-3,-.104,(11,11),.12),
    'jump': Pose((-12,6,-8),(87,112),(18,12),6,.119,(29,37),.9),
    'land': Pose((12,-4,3),(57,66),(36,35),-4,-.076,(6,5),.61),
    'showStar': Pose((-5,12,-9),(38,89),(18,24),7,.030,(14,0),.82),
    'chest': Pose((7,-8,4),(6,15),(65,66),-3,-.012,(0,0),.18),
    'nod': Pose((18,3,-2),(12,35),(52,54),3,-.044,(0,3),.32),
    'toast': Pose((-8,11,-4),(33,113),(35,12),6,.060,(20,0),.97),
    'punch': Pose((-7,-8,12),(105,51),(18,48),-10,.054,(0,26),.42),
    'twirl': Pose((-7,24,-9),(76,100),(28,16),12,.053,(22,0),.96),
    'openBook': Pose((13,-8,5),(9,24),(66,63),-4,-.015,(0,4),.97),
    'scribbleLeft': Pose((16,-15,4),(9,-2),(54,76),-7,-.030,(0,5),.81),
    'scribbleRight': Pose((12,7,-5),(13,16),(58,61),4,-.021,(3,0),.76),
    'hug': Pose((5,-6,9),(-8,-5),(72,71),-5,.006,(0,8),.03),
    'salute': Pose((-5,9,-7),(12,81),(17,59),5,.036,(12,0),.12),
    'march': Pose((0,-8,6),(39,58),(32,28),-7,.041,(0,34),.18),
    'holdBoat': Pose((12,11,-5),(10,36),(64,58),3,-.035,(3,0),.05),
    'launch': Pose((-5,20,-12),(43,62),(21,16),10,.035,(19,0),1),
    'follow': Pose((-8,25,-7),(56,70),(16,18),7,.012,(13,0),.88),
    'bow': Pose((21,0,3),(26,40),(55,48),-3,-.088,(0,7),.32),
    'present': Pose((-3,-6,4),(27,58),(55,38),-3,.011,(0,6),.64),
    'waveOut': Pose((-6,-14,9),(106,54),(15,24),-8,.048,(0,22),.48),
    'waveIn': Pose((-2,-4,4),(74,51),(62,27),-4,.022,(0,12),.54),
    'tiptoe': Pose((-9,9,-7),(35,28),(18,22),6,.080,(13,3)),
    'sway': Pose((1,-7,9),(27,25),(25,18),-7,.010,(0,10)),
    'yawn': Pose((-13,1,3),(12,36),(10,87),1,.018,(0,0)),
    'snooze': Pose((19,-12,-18),(8,11),(60,63),-14,-.113,(15,13)),
    'startled': Pose((-16,4,6),(49,46),(28,29),3,.078,(13,17)),
    'stretchUp': Pose((-16,1,-5),(144,128),(17,15),-6,.082,(10,17)),
    'stretchSide': Pose((-3,14,17),(80,131),(11,21),13,.019,(12,0)),
    'blow': Pose((13,20,-7),(16,34),(21,89),7,-.034,(0,5),.83),
    'catch': Pose((-9,23,-12),(61,87),(27,30),11,.033,(8,4),.66),
    'hearShell': Pose((0,14,-12),(16,82),(22,69),6,.009,(4,5),.61),
    'compass': Pose((18,9,-1),(38,28),(63,72),3,-.024,(0,0),.36),
    'pointAhead': Pose((-6,27,-5),(28,96),(48,16),10,.022,(16,3),.89),
    'dipLeft': Pose((10,-24,13),(64,50),(41,53),-12,-.067,(0,19),.42),
    'dipRight': Pose((10,22,-14),(54,75),(52,25),12,-.057,(21,0),.58),
    'starUp': Pose((-21,14,-7),(44,86),(17,33),7,.044,(16,0),.88),
    'starCatch': Pose((11,8,2),(42,37),(64,68),3,-.064,(8,7),.54),
    'clap': Pose((3,0,1),(3,2),(74,75),1,-.009,(2,4),.1),
    'curtsey': Pose((16,-2,-9),(39,42),(38,48),-7,-.091,(22,5),.49),
    'promise': Pose((2,12,-8),(82,19),(64,67),6,.028,(4,17),.62),
}

# Original voice recordings include short leading pauses; beats use that time
# for anticipation. Each score ends in neutral after the last spoken syllable.
scores = {
    'bubble.investigate': [(0,'rest'),(.18,'listen'),(.52,'peek'),(.89,'focus'),(1.23,'far'),(1.52,'trace'),(1.78,'focus'),(2.06,'offer'),(2.57,'rest')],
    'cotton.investigate': [(0,'rest'),(.34,'listen'),(.86,'trace'),(1.24,'focus'),(1.54,'listen'),(2.07,'offer'),(2.56,'invite'),(3.20,'rest')],
    'bell.investigate': [(0,'rest'),(.24,'surprise'),(.47,'listen'),(.82,'peek'),(1.18,'far'),(1.47,'crouch'),(1.74,'dashRight'),(1.93,'focus'),(2.50,'rest')],
    'bubble.replay': [(0,'rest'),(.20,'listen'),(.52,'leftCard'),(.93,'rightCard'),(1.16,'lineUp'),(1.47,'leftCard'),(1.76,'lineUp'),(2.40,'rest')],
    'cotton.replay': [(0,'rest'),(.39,'chest'),(.72,'weighLeft'),(1.11,'lineUp'),(1.57,'weighRight'),(1.98,'present'),(2.66,'rest')],
    'bell.replay': [(0,'rest'),(.20,'startRace'),(.43,'dashLeft'),(.75,'startRace'),(1.04,'dashRight'),(1.33,'leftCard'),(1.70,'rightCard'),(1.95,'lineUp'),(2.52,'rest')],
    'bubble.adopted': [(0,'rest'),(.25,'crouch'),(.58,'jump'),(.81,'land'),(1.02,'showStar'),(1.40,'toast'),(1.67,'showStar'),(2.16,'rest')],
    'cotton.adopted': [(0,'rest'),(.23,'chest'),(.43,'nod'),(.68,'chest'),(1.16,'present'),(1.72,'showStar'),(2.02,'nod'),(2.62,'rest')],
    'bell.adopted': [(0,'rest'),(.22,'crouch'),(.45,'punch'),(.69,'land'),(.96,'showStar'),(1.28,'twirl'),(1.66,'toast'),(1.97,'showStar'),(2.44,'rest')],
    'bubble.retained': [(0,'rest'),(.25,'openBook'),(.60,'scribbleLeft'),(.89,'scribbleRight'),(1.15,'scribbleLeft'),(1.49,'scribbleRight'),(1.94,'hug'),(2.24,'nod'),(2.80,'rest')],
    'cotton.retained': [(0,'rest'),(.28,'listen'),(.63,'openBook'),(1.16,'nod'),(1.71,'hug'),(2.20,'sway'),(2.47,'hug'),(3.02,'rest')],
    'bell.retained': [(0,'rest'),(.24,'salute'),(.55,'nod'),(.94,'hug'),(1.16,'crouch'),(1.46,'march'),(1.80,'salute'),(2.02,'present'),(2.54,'rest')],
    'bubble.completed': [(0,'rest'),(.21,'holdBoat'),(.60,'crouch'),(.94,'holdBoat'),(1.14,'launch'),(1.42,'follow'),(1.83,'invite'),(2.06,'follow'),(2.63,'rest')],
    'cotton.completed': [(0,'rest'),(.22,'holdBoat'),(.66,'present'),(1.08,'bow'),(1.37,'holdBoat'),(1.85,'offer'),(2.17,'present'),(2.86,'rest')],
    'bell.completed': [(0,'rest'),(.20,'offer'),(.49,'waveIn'),(.75,'waveOut'),(1.00,'waveIn'),(1.25,'holdBoat'),(1.64,'launch'),(1.91,'follow'),(2.46,'rest')],
    'idle.peek': [(0,'rest'),(.68,'listen'),(1.32,'trace'),(1.98,'listen'),(2.76,'rest'),(4.60,'rest')],
    'idle.fin': [(0,'rest'),(.55,'offer'),(1.03,'waveIn'),(1.48,'invite'),(2.20,'sway'),(2.85,'rest'),(4.60,'rest')],
    'idle.toe': [(0,'rest'),(.46,'sway'),(1.00,'tiptoe'),(1.53,'march'),(2.18,'sway'),(2.85,'rest'),(4.60,'rest')],
    'idle.tail': [(0,'rest'),(.63,'sway'),(1.12,'listen'),(1.68,'sway'),(2.28,'tiptoe'),(2.88,'rest'),(4.60,'rest')],
    'idle.bubbles': [(0,'rest'),(.41,'listen'),(.76,'blow'),(1.25,'blow'),(1.64,'catch'),(2.16,'follow'),(2.62,'startled'),(3.18,'rest'),(4.60,'rest')],
    'idle.nap': [(0,'rest'),(.46,'yawn'),(1.03,'snooze'),(1.88,'snooze'),(2.27,'nod'),(2.65,'startled'),(3.14,'rest'),(4.60,'rest')],
    'idle.stretch': [(0,'rest'),(.48,'crouch'),(1.03,'stretchUp'),(1.63,'stretchSide'),(2.17,'stretchUp'),(2.78,'rest'),(4.60,'rest')],
    'idle.shell': [(0,'rest'),(.61,'offer'),(1.14,'hearShell'),(1.78,'hearShell'),(2.27,'listen'),(2.82,'offer'),(3.46,'rest'),(4.60,'rest')],
    'idle.compass': [(0,'rest'),(.59,'compass'),(1.11,'compass'),(1.71,'trace'),(2.33,'pointAhead'),(2.91,'rest'),(4.60,'rest')],
    'idle.twirl': [(0,'rest'),(.44,'dipLeft'),(.74,'tiptoe'),(1.32,'twirl'),(1.88,'twirl'),(2.43,'dipRight'),(2.94,'bow'),(3.46,'rest'),(4.60,'rest')],
}

props_for = {'investigate': ['Glass'], 'replay': ['Chart -1','Chart 1'],
             'adopted': ['Medal'], 'retained': ['Journal'], 'completed': ['Boat']}
idle_props = {'shell': ['Shell'], 'compass': ['Compass']}

# Alternate performances keep the original duration and use the same recording.
alternate = {
    'investigate': [(.12,'surprise'),(.28,'focus'),(.46,'dipLeft'),(.64,'far'),(.76,'focus'),(.85,'pointAhead')],
    'replay': [(.12,'lineUp'),(.26,'weighRight'),(.43,'weighLeft'),(.56,'rightCard'),(.72,'leftCard'),(.85,'lineUp')],
    'adopted': [(.12,'showStar'),(.30,'starUp'),(.43,'starUp'),(.57,'starCatch'),(.70,'clap'),(.83,'showStar')],
    'retained': [(.14,'openBook'),(.30,'scribbleRight'),(.49,'hug'),(.61,'sway'),(.73,'promise'),(.84,'hug')],
    'completed': [(.14,'holdBoat'),(.31,'curtsey'),(.42,'present'),(.56,'launch'),(.72,'waveOut'),(.84,'bow')],
}
for name, beats in tuple(scores.items()):
    style, action = name.split('.')
    if style == 'idle':
        continue
    duration = beats[-1][0]
    scores[name+'.alt'] = [(0,'rest'), *[(duration*t,k) for t,k in alternate[action]],
                           (duration,'rest')]


def animate(rig, accessor, scene):
    def vec(eulers):
        return Rotation.from_euler('xyz', eulers, degrees=True)
    for name,beats in scores.items():
        style,action,*variant=name.split('.')
        idle=style=='idle'
        duration=beats[-1][0]
        times=np.linspace(0,duration,round(duration*24)+1)
        # PCHIP preserves holds and never overshoots either end of a gesture.
        values=np.array([[*p.look,*p.lift,*p.fold,p.lean,p.rise,*p.feet,p.prop]
                         for _,key in beats for p in [poses[key]]])
        beat_times=np.array([t for t,_ in beats])
        slopes=PchipInterpolator(beat_times,values).derivative()(beat_times)
        slopes[[0,-1]]=0
        curve=CubicHermiteSpline(beat_times,values,slopes)
        def at(delay=0):
            # Catch up smoothly as the performance settles into the next idle.
            settle = np.clip((duration-times)/.42,0,1)
            delay = delay*settle**2*(3-2*settle)
            return curve(np.clip(times-delay,0,duration)).T
        pitch,yaw,roll,left,right,fold_l,fold_r,lean,rise,foot_l,foot_r,accent=at()
        if idle:
            left=left*.68;right=right*.68
        channels=[];samplers=[];time_cache={}
        def track(joint,path,keys,data,mode='LINEAR'):
            table=tuple(keys)
            if table not in time_cache:
                time_cache[table]=accessor([(float(t),) for t in table],'f','SCALAR')
            data=np.asarray(data)
            if path=='rotation':
                data=vec(data).as_quat()
            kind={'rotation':'VEC4','scale':'VEC3','translation':'VEC3','weights':'SCALAR'}[path]
            out=accessor(data.tolist(),'f',kind)
            channels.append(dict(sampler=len(samplers),target=dict(node=joint,path=path)))
            samplers.append(dict(input=time_cache[table],output=out,interpolation=mode))
        zero=times*0
        def xyz(x=0,y=0,z=0):
            return np.column_stack((zero+x,zero+y,zero+z))
        def rot(joint,x=0,y=0,z=0):
            angles=xyz(x,y,z);track(joint,'rotation',times,angles);return angles
        breath=np.sin(times*2*math.pi/duration)**2*.013 if idle else zero
        spin=zero
        if action=='twirl':
            turn=np.clip((times-.70)/1.63,0,1)
            spin=360*turn**2*(3-2*turn)
        body_angles=rot(rig['body'],pitch*.32,yaw*.43+spin,lean)
        body_rotation=vec(body_angles)
        air=PchipInterpolator([t for t,_ in beats],[.105 if k=='jump' else 0 for _,k in beats])(times)
        root_shift=xyz(-lean*.0035,.98+np.minimum(rise,0)*.74+np.maximum(rise,0)*.20+breath*.34+air,0)
        turn=Rotation.from_euler('y',spin[:,None],degrees=True)
        root_shift+=TURN_PIVOT-turn.apply(np.tile(TURN_PIVOT,(len(times),1)))
        legs=leg_tracks(rig,scene,body_rotation,root_shift,spin,(foot_l,foot_r),rise,air,action,times)
        track(rig['body'],'translation',times,root_shift)
        slow=at(.092)
        head_angles=rot(rig['head'],slow[0],slow[1],slow[2])
        neck=np.array([0,1.124,.041])
        mouth=neck+vec(head_angles).apply(np.tile(np.array([-.027,1.098,.442])-neck,(len(times),1)))
        lag=at(.15)
        wag=np.sin(times*4*math.pi/duration)*np.sin(times*math.pi/duration)**2
        rot(rig['tail'],8*wag,lag[1]*-.65+wag*(31 if action=='tail' else 13),-lag[7]*1.1+wag*(23 if action=='tail' else 8))
        rot(rig['skirt'],(lag[0]-pitch)*.18,(lag[1]-yaw)*.22,(lag[7]-lean)*.42)
        rot(rig['spout'],5*wag+(lag[0]-pitch)*.56,0,(lag[2]-roll)*1.17)
        rot(rig['hair'],(lag[0]-pitch)*.20,(lag[1]-yaw)*.20,(lag[2]-roll)*.20)
        wrist_frames=[]
        for i,(sign,lift,fold,foot) in enumerate([(-1,left,fold_l,foot_l),(1,right,fold_r,foot_r)]):
            frames,wrist=arm_motion(rig,i,action,style,variant,times,duration,lift,fold,accent,mouth)
            for joint,angles in zip((rig['arms'][i],rig['elbows'][i],rig['palms'][i]),frames):
                track(joint,'rotation',times,angles)
            wrist_frames.append(wrist)
            grip = np.sin(np.pi*np.clip(times/.38,0,1)*.5)*np.clip((duration-times)/.38,0,1)
            if idle: grip*=np.clip((3.46-times)/.65,0,1)
            pinch = action in ('retained','replay') or (i==1 and action in ('shell','compass','investigate'))
            hold = action=='completed' or (i==1 and action=='adopted')
            writing=i==1 and action=='retained' and (variant or style=='bubble')
            for j,joint in enumerate(rig['digits'][i]):
                curl=(24+j*5 if pinch else 14+j*3 if hold else 4+j*1.4)
                if writing and j==0:curl=37
                rot(joint,-(3+grip*curl))
                distal=(28+j*4 if pinch else 21+j*3 if hold else 5+j)
                if writing and j==0:distal=40
                rot(rig['knuckles'][i][j],-(4+grip*distal))
            thumb=(-11,-24,2) if writing else (-19 if pinch else -8,-sign*(13 if pinch else 6),sign*6)
            rot(rig['thumbs'][i],*(grip*a for a in thumb))
            for joint,keys in zip((rig['legs'][i],rig['knees'][i],rig['ankles'][i]),legs[i]):
                track(joint,'rotation',times,keys)
        # Eyelids snap independently of the eased body, including a held squint on a bow.
        blink=next((t for t,k in beats if k in ('crouch','bow','nod','listen')),duration*.57)
        blink=max(.22,blink)
        keys=[0,.48,2.48,duration] if action=='nap' else [0,blink,blink+.14,duration]
        for joint,opened in [(rig['eyes_open'],1),(rig['eyes_closed'],0)]:
            track(joint,'scale',keys,[(v,v,v) for v in (opened,1-opened,opened,opened)],'STEP')
        if not idle:
            # Bake articulation from the shipped performance. Silence closes the
            # mouth, including the breaths between phrases; playback is offline.
            sound=Path(__file__).resolve().parents[1]/'assets/voices'/style/(action+'.mp3')
            pcm=np.frombuffer(subprocess.check_output(['ffmpeg','-nostdin','-v','error','-i',str(sound),
                '-ac','1','-ar','16000','-f','f32le','pipe:1']),dtype='<f4')
            volume=[]
            for t in times:
                center=round(t*16000);frame=pcm[max(0,center-240):center+240]
                volume.append(np.sqrt(np.mean(frame**2)) if len(frame) else 0)
            level=np.clip((np.array(volume)-.009)/max(.02,np.percentile(volume,87)-.009),0,1)
            opening=.98*np.sqrt(level)
        elif action=='nap':
            opening=np.exp(-((times-.49)/.25)**2)*np.minimum(times/.16,1)**2
        elif action=='bubbles':
            opening=.27*np.exp(-((times-1.03)/.42)**4)
        else:
            opening=zero
        purse=np.clip((times-.43)/.23,0,1)*np.clip((1.55-times)/.22,0,1) if action=='bubbles' else zero
        targets=np.column_stack((1-opening,purse)).reshape(-1,1)
        track(rig['eyes_open'],'weights',times,targets)
        channels.append(dict(sampler=channels[-1]['sampler'],target=dict(node=rig['eyes_closed'],path='weights')))
        if action=='bubbles':
            for i,joint in enumerate(rig['bubbles']):
                start=.91+i*.21
                u=np.clip((times-start)/1.05,0,1)
                size=np.sin(math.pi*u)**.52
                size[(u==0)|(u==1)]=0
                pos=scene['nodes'][joint]['translation']
                track(joint,'translation',times,xyz(pos[0]+(.22+.029*i)*u+.027*np.sin(7*u),
                    pos[1]+(.43+.05*i)*u,pos[2]+.09*u))
                track(joint,'scale',times,xyz(size,size,size))
        if action=='compass':
            rot(rig['needle'],0,0,48*accent+15*wag)
        visible=idle_props.get(action,[]) if idle else props_for[action]
        if action=='retained' and (variant or style=='bubble'):
            visible=visible+['Pencil']
        if visible:
            for item in visible:
                joint=rig['props'][item]
                on,off=(.22,3.46) if idle else (.12,duration)
                track(joint,'scale',[0,on,on+.22,off-.46,off-.15,duration],
                      [(v,v,v) for v in (0,0,1,1,0,0)])
                if item=='Journal':
                    rot(joint,0,0,0)
                    rot(rig['cover'],0,-78*accent,0)
                    continue
                side=0 if item=='Chart -1' else 1
                # Keep the wrist prop readable even at full elbow flexion.
                s=-1 if side==0 else 1
                tip=(accent-.5)*34
                if item=='Medal' and style=='bell': tip=accent*110
                angles=xyz(-8+accent*8,16*s*accent,s*tip)
                if item=='Pencil': angles=xyz(42,0,37)
                correction=wrist_frames[side].inv()*vec(angles)
                track(joint,'rotation',times,correction.as_euler('xyz',degrees=True))
                if item=='Medal' and variant:
                    lift=np.sin(np.clip((times/duration-.24)/.39,0,1)*math.pi)**2
                    shift=wrist_frames[side].inv().apply(xyz(.09*lift,.30*lift,.09*lift))
                    track(joint,'translation',times,shift+scene['nodes'][joint]['translation'])
                if item=='Boat' and (variant or style!='cotton'):
                    # Glide above the extended palm after release, then disappear before returning.
                    send=duration*.56 if variant else 1.06 if style=='bubble' else 1.46
                    drift=np.clip((times-send)/.66,0,1);drift=drift*drift*(3-2*drift)
                    shift=wrist_frames[side].inv().apply(xyz(.21*drift,.16*np.sin(drift*math.pi/2),.09*drift))
                    track(joint,'translation',times,shift+scene['nodes'][joint]['translation'])
        scene['animations'].append(dict(name=name,samplers=samplers,channels=channels))
