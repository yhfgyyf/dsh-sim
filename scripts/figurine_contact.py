"""Two-link posing in body coordinates. World-space prop poses are independent of wrist flexion."""
import numpy as np
from scipy.spatial.transform import Rotation

FOREFOOT_OFFSET = np.array([0, 0, .134])
TURN_PIVOT = np.array([-.110, 0, .085]) + FOREFOOT_OFFSET

def arc(a,b):
    a=np.asarray(a)/np.linalg.norm(a); b=np.asarray(b)/np.linalg.norm(b)
    cross=np.cross(a,b); length=np.linalg.norm(cross)
    if length<1e-9:
        if np.dot(a,b)>0:return Rotation.identity()
        ortho=np.eye(3)[np.argmin(abs(a))]
        return Rotation.from_rotvec(np.pi*np.cross(a,ortho)/np.linalg.norm(np.cross(a,ortho)))
    return Rotation.from_rotvec(cross/length*np.arctan2(length,np.dot(a,b)))

def aim(e1,e2,target,pole):
    axis=target/np.linalg.norm(target); a=np.linalg.norm(e1); b=np.linalg.norm(e2)
    length=np.clip(np.linalg.norm(target),abs(a-b)+1e-5,a+b-1e-5)
    along=(length**2+a*a-b*b)/(2*length)
    bend=pole-axis*np.dot(pole,axis);bend/=max(1e-7,np.linalg.norm(bend))
    elbow=axis*along+bend*np.sqrt(max(0,a*a-along*along))
    upper=arc(e1,elbow);lower=arc(e2,upper.inv().apply(axis*length-elbow))
    return upper,lower

def blend(a,b,t):
    return a*Rotation.from_rotvec((a.inv()*b).as_rotvec()*t)

def rest_hand(forearm,side):
    # Fingers continue the sleeve axis. Thumbs point forward; palms face the thighs.
    return arc([0,-1,0],forearm)*Rotation.from_euler('y',-side*76,degrees=True)

GRIP=np.array([0.,-.073,.026])
# Midpoint of the opposed index/thumb pads in the writing grip.
PEN_GRIP=np.array([.0335,-.0688,.0457])
PEN=Rotation.from_euler('xyz',[42,0,37],degrees=True)

def grip_position(action,s,t,l,h,pen):
    if action=='retained':
        if s==1 and pen:
            page=np.array([.087+.021*np.sin(9*t),.811+.024*np.cos(5*t),.349])
            return page-PEN.apply([0,-.115,0])
        return np.array([s*.126,.750,.335])
    if action=='replay':return np.array([s*(.364+.028*h),.975+.094*np.clip(l/90,0,1),.375])
    if action=='completed':return np.array([.128+.102*h if s==1 else -.032,.804+.064*h,.343 if s==1 else .302])
    if action=='adopted':return np.array([.348+.057*h,.967+.141*h,.335])
    if action=='investigate':return np.array([.304+.076*h,.929+.131*h,.351])
    if action=='shell':return np.array([.463,1.068+.065*h,.327])
    return np.array([.255+.035*h,.916+.024*h,.329])

def arm_motion(rig,i,action,style,variant,times,duration,lift,fold,accent,mouth):
    s=(-1,1)[i];e1=rig['elbow_vectors'][i];e2=rig['palm_vectors'][i];base=rig['shoulders'][i]
    neutral=rest_hand(e2,s);axis=e2/np.linalg.norm(e2)
    pen=action=='retained' and (variant or style=='bubble')
    paired=action in ('retained','replay','completed')
    holding=paired or (i==1 and action in ('adopted','investigate','shell','compass'))
    twist={'retained':37 if i and pen else 65,'completed':66,'replay':30,'investigate':26,'shell':26,'adopted':55,'compass':57}
    flex={'retained':-19 if i and pen else -12,'completed':-16,'replay':6,'investigate':8,'shell':10,'adopted':-14,'compass':-12}
    frames=[[],[],[]];orientations=[]
    near_lips=i==1 and action in ('nap','bubbles')
    mount=PEN_GRIP if i==1 and pen else GRIP
    for t,l,f,h,lip in zip(times,lift,fold,accent,mouth):
        w=np.clip(t/.42,0,1)*np.clip((duration-t)/.43,0,1)
        if style=='idle':w*=np.clip((3.4-t)/.50,0,1)
        if near_lips:
            start,attack,release,end=(.09,.42,.53,.86) if action=='nap' else (.38,.74,1.24,1.60)
            w=np.clip((t-start)/(attack-start),0,1)*np.clip((end-t)/(end-release),0,1)
        w=w*w*(3-2*w)
        upper=Rotation.from_euler('xyz',[-.18*f,-s*l*.10,s*l],degrees=True)
        lower=Rotation.from_euler('xyz',[-f,0,-s*f*.15],degrees=True)
        roll=twist[action]*w if holding else min(l,110)*.27
        bend=flex[action]*w if holding else -min(f,90)*.11
        pronation=Rotation.from_rotvec(-s*axis*np.deg2rad(roll))
        palm=neutral*Rotation.from_euler('xz',[bend,s*(5*w if holding else min(l,100)*.03)],degrees=True)
        if (holding or near_lips) and w>0:
            if near_lips:
                contact=lip+np.array([.099 if action=='nap' else .144,-.070,.035])
            else:
                contact=grip_position(action,s,t,l,h,pen)
            # Solve the articulated knuckle contact rather than forcing a global hand angle.
            # The grip is offset from the wrist, so update its lever after solving the elbow.
            shoulder_pose,elbow_pose=upper,lower
            desired=contact-base
            pole=np.array([s*.7,-1.,-.23])
            for _ in range(32 if i==1 and pen else 10):
                a,b=aim(e1,e2,desired,pole)
                posed=a*b*pronation*palm
                nxt=contact-base-posed.apply(mount)
                if np.linalg.norm(nxt-desired)<1e-7:break
                desired=.20*desired+.80*nxt
            upper=blend(shoulder_pose,a,w);lower=blend(elbow_pose,b,w)
        lower=lower*pronation
        orientations.append(upper*lower*palm)
        for dest,r in zip(frames,(upper,lower,palm)):dest.append(r.as_euler('xyz',degrees=True))
    return [np.asarray(a) for a in frames],Rotation.concatenate(orientations)

def shoe_pose(i,spin,tilt,clearance):
    """Rotate each shoe about the forefoot while keeping its sole on the support plane."""
    side=(-1,1)[i]
    rest=np.array([side*.110,.225,.085]);swing=Rotation.from_euler('y',spin,degrees=True)
    ankle=TURN_PIVOT+swing.apply(rest-TURN_PIVOT)
    angle=np.deg2rad(tilt)
    toe=FOREFOOT_OFFSET;step=Rotation.from_euler('x',tilt,degrees=True)
    # Rotate about the ball of the foot; the underside is the lower of two ellipsoids.
    ankle+=swing.apply(toe-step.apply(toe))
    lowest=min(cy*np.cos(angle)-cz*np.sin(angle)-np.hypot(ry*np.cos(angle),rz*np.sin(angle))
               for cy,cz,ry,rz in [(-.074,.041,.013,.106),(-.080,-.021,.015,.034)])
    ankle[1]=.130+clearance-lowest
    return ankle,swing*step

def leg_tracks(rig,scene,body_rotation,root,spin,feet,rise,air,action,times):
    """Fit the body's height to reachable shoe targets before solving either knee."""
    tracks=[]
    for i in range(2):
        foot=feet[i]
        clearance=.00165*np.maximum(foot-feet[1-i]-3,0)
        if action=='twirl':
            turn=np.clip((times-.70)/1.63,0,1)
            pivoting=(turn>0)&(turn<1)
            if i==0:clearance=np.where(pivoting,0,clearance)
            else:clearance+=.042*np.sin(np.pi*turn)**2
        poses=[shoe_pose(i,spin[j],foot[j]*.86+max(0,rise[j])*88,clearance[j]+air[j])
               for j in range(len(times))]
        hip=np.array(scene['nodes'][rig['legs'][i]]['translation'])
        thigh=np.array(scene['nodes'][rig['knees'][i]]['translation'])
        shin=np.array(scene['nodes'][rig['ankles'][i]]['translation'])
        targets=np.stack([a for a,_ in poses])
        reach=(np.linalg.norm(thigh)+np.linalg.norm(shin))*.992
        delta=body_rotation.apply(np.tile(hip,(len(times),1)))+root-targets
        max_height=np.sqrt(np.maximum(0,reach**2-delta[:,0]**2-delta[:,2]**2))
        root[:,1]-=np.maximum(0,delta[:,1]-max_height)
        tracks.append((poses,hip,thigh,shin))
    result=[]
    for i,(poses,hip,thigh,shin) in enumerate(tracks):
        rotations=[[],[],[]]
        for j,(ankle,shoe) in enumerate(poses):
            target=body_rotation[j].inv().apply(ankle-root[j])-hip
            a,b=aim(thigh,shin,target,np.array([(-1,1)[i]*.10,0,1.]))
            for out,r in zip(rotations,(a,b,(body_rotation[j]*a*b).inv()*shoe)):
                out.append(r.as_euler('xyz',degrees=True))
        result.append(rotations)
    return result
