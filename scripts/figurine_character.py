"""Build the articulated porcelain figure in the calibrated turnaround coordinate system."""
import math
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from figurine_wardrobe import wardrobe, paint_islands
from scipy.interpolate import PchipInterpolator

from scipy.spatial.transform import Rotation

S = .00575
def world_y(py): return .125+(424-py)*S
def world_x(px): return (px-185)*S
def mix(a,b,t): return np.array(a)*(1-t)+np.array(b)*t

def normals(points, triangles):
    p=np.asarray(points); f=np.asarray(triangles).reshape(-1,3)
    n=np.zeros_like(p,dtype=float)
    fn=np.cross(p[f[:,1]]-p[f[:,0]],p[f[:,2]]-p[f[:,0]])
    for i in range(3): np.add.at(n,f[:,i],fn)
    return n/np.maximum(np.linalg.norm(n,axis=1,keepdims=True),1e-9)

def strip_grid(rows,wrap=True):
    n=len(rows[0]); indices=[]
    for j in range(len(rows)-1):
        for i in range(n if wrap else n-1):
            k=(i+1)%n; a=j*n+i; b=j*n+k
            indices.extend(((a,b,b+n),(a,b+n,a+n)))
    return np.asarray(indices)

def texture_atlas(directory):
    atlas=Image.new('RGB',(4096,2048),'#ffdfd0')
    ref=Image.open(directory/'dsh-pet-reference.png').convert('RGB')
    atlas.paste(ref,(2048,0));paint_islands(atlas,ref)
    # Independent facial island. Only the iris and lash regions borrow reference pixels.
    region=(110,180,250,278); scale=6; w,h=840,588
    yy,xx=np.mgrid[:h,:w]; x=110+xx/scale;y=180+yy/scale
    blush=np.exp(-((abs(x-181.6)-39)/12)**2-((y-245)/7)**2)
    shade=np.clip((y-251)/30,0,.65)
    skin=np.array([255,235,226])-blush[:,:,None]*np.array([2,21,16])-shade[:,:,None]*[4,10,9]
    base=Image.fromarray(np.uint8(skin)); b=ref.width/900
    portrait=ref.transform((w,h),Image.Transform.AFFINE,(b/scale,0,110*b,0,b/scale,180*b),Image.Resampling.BICUBIC)
    mask=Image.new('L',(w,h)); ink=ImageDraw.Draw(mask)
    eyes=[[(124,223),(127,216),(132,213),(137,212),(147,212.7),(153,215),(158,219),(160,225),(161,235),(158,243),(152,246),(142,246),(135,243),(130,238),(126,234)],
          [(194,221),(198,216),(205,212),(214,211.5),(222,213),(227,216),(234,220),(237,223),(233,233),(228,243),(222,246),(209,246),(202,243),(198,237)]]
    for pts in eyes: ink.polygon([((a-110)*scale,(b-180)*scale) for a,b in pts],fill=255)
    mask=mask.filter(ImageFilter.GaussianBlur(.75*scale))
    op=Image.composite(portrait,base,mask)
    cl=base.copy(); d=ImageDraw.Draw(cl)
    for cx in (149.8,213.6):
        t=np.linspace(-1,1,64)
        top=[((cx+14*q-110)*scale,(234-2.3*(1-q*q)-180)*scale) for q in t]
        bot=[((cx+14*q-110)*scale,(234-2.3*(1-q*q)+1.6*(1-q*q)-180)*scale) for q in t[::-1]]
        d.polygon(top+bot,fill='#4c3549')
    # Fine upper-lip ink terminates at the two corners of the sculpted cavity.
    for painted in (op,cl):
        draw=ImageDraw.Draw(painted)
        coords=[((180.3+t*1.91-110)*6,(254.76+.30*t*t-180)*6) for t in np.linspace(-1,1,33)]
        draw.line(coords,fill='#94616b',width=3)
    atlas.paste(base,(900,1110))
    for idx,im in enumerate((op,cl)):
        atlas.paste(im,(2050+idx*950,1110))
    ImageDraw.Draw(atlas).rectangle((2060,1790,2150,1850),fill='#713d4b')
    return atlas

def skin_uv(px,py,closed=False):
    return ((2050+950*closed+(np.clip(px,111,249)-110)*6)/4096,
            (1110+(np.clip(py,181,277)-180)*6)/2048)
def ref_uv(px,py):
    return ((2048+np.asarray(px)*1920/900)/4096,np.asarray(py)*1920/900/2048)

def face_profile():
    profile=np.array([(132,.012,.012,.016),(145,.17,.15,.02),(160,.267,.245,.025),
        (181,.35,.314,.028),(200,.392,.381,.036),(220,.418,.425,.046),
        (240,.376,.39,.069),(249,.358,.36,.089),(256,.327,.328,.096),
        (261,.271,.286,.102),(264,.202,.236,.108),(266,.142,.174,.102),
        (268,.100,.122,.089),(271,.078,.084,.081),(277,.071,.071,.078),(283,.076,.071,.077)])
    return PchipInterpolator(profile[:,0],profile[:,1:],axis=0)

def face_mesh():
    # A single ring surface from collar to crown. Paired lip rows open into a shallow cup.
    interp=face_profile()
    angles=np.unique(np.round(np.r_[np.linspace(-np.pi,np.pi,181)[:-1],np.linspace(-.072,.072,29)],7))
    levels=np.unique(np.r_[np.linspace(132,283,100),np.linspace(248,261,38),254.8])
    levels=np.sort(np.r_[levels,254.8])[::-1]; rows=[];uv=[];closed_uv=[];delta=[];fingers=[]
    prior=False; lip_rows=[]; face_normals=[]
    for py in levels:
        rx,rz,cz=interp(py); row=[]
        at_lip=abs(py-254.8)<1e-6
        lower=(py>254.8 or (at_lip and not prior))
        if at_lip: lip_rows.append(len(rows));prior=True
        for phi in angles:
            x=world_x(180.3)+rx*np.sin(phi)
            cs=np.cos(phi)
            def point(angle,pixel):
                rx,rz,cz=interp(pixel);xx=world_x(180.3)+rx*np.sin(angle);cosine=np.cos(angle)
                nose=.025*np.exp(-((xx-world_x(180.3))/.058)**2-((pixel-246)/5.8)**2)*max(cosine,0)**10
                lip=(xx-world_x(180.3))/.0118
                span=max(0,1-lip*lip)**.72 if cosine>.98 else 0
                spread=span*np.exp(-((pixel-254.8)/3.0)**2)
                z=cz+rz*cosine+nose+span*.00036*np.exp(-((pixel-254.8)/2.2)**2)
                z+=.037*np.exp(-((pixel-250)/13)**2)*max(cosine,0)**1.7
                z+=.035*np.exp(-((pixel-265)/6.8)**2)*max(cosine,0)**1.4
                jaw_lift=.067*np.exp(-((pixel-261)/16)**2)*(1-cosine)*.77
                chin_lift=.019*np.exp(-((pixel-264)/6.5)**2)*max(cosine,0)**.65
                yy=world_y(pixel)+jaw_lift+chin_lift+spread*.0013*(1-lip*lip)
                return np.array([xx,yy,z]),spread
            rest,spread=point(phi,py);dy=spread*(-.019 if lower else .0065)
            q=rest+[0,dy,-.002*spread]
            tangent=point(phi+.0005,py)[0]-point(phi-.0005,py)[0]
            vertical=point(phi,py-.02)[0]-point(phi,py+.02)[0]
            analytic=np.cross(tangent,vertical);analytic/=max(np.linalg.norm(analytic),1e-12)
            face_normals.append(analytic)
            row.append(q);delta.append([0,-dy-(.0007 if lower else -.0007)*spread,.002*spread])
            px=185+x/S
            # Side and rear skin share a clean island, away from the printed eyes.
            face_x=px if cs>=0 else (111 if x<world_x(180.3) else 249)
            u,v=skin_uv(face_x,py);uv.append((u,v))
            u,v=skin_uv(face_x,py,True);closed_uv.append((u,v))
        rows.append(row)
    p=np.array(rows).reshape(-1,3);tri=strip_grid(rows); n=len(angles)
    # Inner walls and floor get their own UV so the lip never drags skin color inside.
    lip_row=lip_rows[0]; mask=(tri[:,0]//n==lip_row)&(abs(p[tri,0].mean(1)-world_x(180.3))<.012)&(p[tri,2].mean(1)>.38)
    hole=tri[mask];tri=tri[~mask]
    ids=np.unique(hole); back={k:len(p)+i for i,k in enumerate(ids)}
    inside=p[ids].copy();inside[:,2]-=.008
    uv=np.asarray(uv);closed_uv=np.asarray(closed_uv);delta=np.asarray(delta)
    innertri=[tuple(back[k] for k in t) for t in hole]
    from collections import Counter
    edges=Counter(tuple(sorted((int(t[i]),int(t[(i+1)%3])))) for t in hole for i in range(3))
    for (a,b),cnt in edges.items():
        if cnt==1: innertri.extend(((a,b,back[b]),(a,back[b],back[a])))
    p=np.vstack((p,inside));tri=np.vstack((tri,innertri))
    center=np.tile((2100/4096,1810/2048),(len(ids),1))
    return p,tri,np.vstack((uv,center)),np.vstack((closed_uv,center)),np.vstack((delta,delta[ids])),np.vstack((face_normals,np.tile([0.,0.,1.],(len(ids),1))))

def swept(centers,radii,segments=32,ripple=0):
    centers=np.asarray(centers,float);radii=np.asarray(radii,float)
    u=np.arange(segments)*2*np.pi/segments
    tangent=np.gradient(centers,axis=0);tangent/=np.linalg.norm(tangent,axis=1)[:,None]
    depth=np.array([0.,0.,1.]) if abs(tangent[0,2])<.93 else np.array([0.,1.,0.])
    rows=[]
    for i,(c,t,(rw,rd)) in enumerate(zip(centers,tangent,radii)):
        side=np.cross(t,depth);side/=max(np.linalg.norm(side),1e-8)
        up=np.cross(side,t); up/=np.linalg.norm(up)
        ring=(np.cos(u)[:,None]*side*rw+np.sin(u)[:,None]*up*rd)
        rows.append(c+ring*(1+ripple*np.cos(u*8)[:,None]))
    p=np.array(rows).reshape(-1,3); f=strip_grid(rows)
    outward=p[0]-centers[0]
    if np.dot(normals(p,f)[0],outward)<0: f=f[:,::-1]
    end=len(p)-segments
    caps=np.array([(0,j+1,j) for j in range(1,segments-1)]+[(end,end+j,end+j+1) for j in range(1,segments-1)])
    if np.dot(normals(p,caps)[0],tangent[0])>0:caps=caps[:,::-1]
    return p,np.vstack((f,caps))

def elliptical(profile,segments=104,folds=0):
    rows=[];phi=np.arange(segments)*2*np.pi/segments
    for y,rx,rz,z in profile:
        wave=1+folds*np.cos(12*phi)
        rows.append(np.column_stack((rx*np.sin(phi)*wave,y+phi*0,z+rz*np.cos(phi)*wave)))
    p=np.array(rows).reshape(-1,3);tri=strip_grid(rows)
    if normals(p,tri)[0,2]<0:tri=tri[:,::-1]
    return p,tri

def build_character(rig, api, directory):
    node,part,emit,skinned=api
    root,head,body=rig['root'],rig['head'],rig['body']
    center=np.array((0,1.124,.041)); origin=np.array((0,.98,0))
    wardrobe(rig,api)
    p,f,uv,blink,delta,face_normals=face_mesh()
    skinned(p,f,uv,blink,delta,face_normals)
    def solid(joint,name,q,f,color):
        return emit(joint,name,q,f,color,normals(q,f),None)
    def tube(joint,name,path,radii,color,segments=28,ripple=0):
        if 3<=len(path)<=12:
            u=np.linspace(0,len(path)-1,(len(path)-1)*7+1)
            path=PchipInterpolator(range(len(path)),path,axis=0)(u)
            radii=PchipInterpolator(np.linspace(0,u[-1],len(radii)),radii,axis=0)(u)
        q,faces=swept(path,radii,segments,ripple);return solid(joint,name,q,faces,color)
    def backed(joint,name,profile,offset,color,folds=0):
        q,idx=elliptical(profile,folds=folds);return solid(joint,name,q-offset,idx,color)
    backed(rig['skirt'],'Petticoat lining',[(.266,.027,.026,.055),(.274,.320,.190,.055),
               (.282,.412,.239,.055),(.310,.434,.249,.055),(.36,.380,.231,.055)],rig['skirt_pos'],'lace',.029)
    for side,s in enumerate((-1,1)):
        shoulder=rig['shoulders'][side];elbow=rig['elbow_vectors'][side];palm=rig['palm_vectors'][side]
        arm=rig['upper'][side];fore=rig['elbows'][side];hand=rig['palms'][side]
        # A continuous circumferential mesh blends at the elbow and into the wrist.
        frac=np.array([-.19,-.12,0,.21,.45,.67,.79,.90,1.,1.10,1.22,1.42,1.63,1.80,1.92,2.])
        radius=np.array([.010,.054,.081,.086,.080,.075,.071,.068,.066,.065,.064,.062,.060,.054,.049,.040])
        centers=[shoulder+elbow*min(t,1)+palm*max(0,t-1) for t in frac]
        q,f=swept(centers,np.stack((radius,radius*.97),axis=1),48,.016)
        t=np.repeat(frac,48)
        bend=np.clip((t-.72)/.56,0,1);bend=bend*bend*(3-2*bend)
        wrist=np.clip((t-1.86)/.14,0,1)*.43
        rig['sleeve_mesh'](q,f,side,np.stack((1-bend,bend-wrist,wrist),axis=1))
        # Turn the hem under to form an actual opening around the wrist.
        fractions=[.73,.76,.80,.92,.956,.965,.931,.850];rad=[.055,.061,.063,.060,.061,.054,.044,.043]
        tube(fore,'Lined cuff '+str(s),[palm*t for t in fractions],[(r,r) for r in rad],'cuff',48)
        for frac in (.78,.91):
            tube(fore,'Cuff piping',[palm*t for t in (frac-.009,frac,frac+.009)],[(.060,.061),(.062,.063),(.060,.061)],'embroidery')
        # One gathered trim ring, with a folded scalloped inner edge.
        phi=np.linspace(0,2*np.pi,80,endpoint=False);rings=[]
        for r,frac,scallop in [(.045,.941,0),(.054,.953,.010),(.051,.970,.010),(.042,.965,.008)]:
            rings.append(palm*frac + np.stack((r*np.sin(phi),-scallop*(.5+.5*np.cos(10*phi)),r*.97*np.cos(phi)),axis=1))
        q=np.array(rings).reshape(-1,3);f=strip_grid(rings)
        solid(fore,'Scalloped cuff facing',q,f,'lace')
        part(hand,'Wrist','porcelain',(0,-.006,0),(.036,.047,.032))
        part(hand,'Palm pad','porcelain',(0,-.039,.005),(.044,.058,.032),(0,0,s*-6))
        for j,(dx,length) in enumerate([(-.030,.047),(-.010,.056),(.010,.052),(.029,.040)]):
            basepos=np.array([-s*dx,-.072+abs(dx)*.18,.010]);w=.012 if j<3 else .010
            finger=node('Finger '+str(j+1)+' '+str(s),hand,basepos)
            rig['digits'][side].append(finger)
            hinge=np.array([-s*dx*.07,-length*.50,.002])
            tube(finger,'Proximal finger',[(0,.008,0),(0,0,0),hinge*.60,hinge],
                 [(w*.65,w*.65),(w,w*1.1),(w,w*1.05),(w*.91,w*.93)],'porcelain',18)
            knuckle=node('Finger joint '+str(j+1)+' '+str(s),finger,hinge)
            rig['knuckles'][side].append(knuckle)
            end=np.array([-s*dx*.04,-length*.50,.008])
            tube(knuckle,'Tapered fingertip',[(0,.004,0),(0,0,0),end*.50,end*.80,end],
                 [(w*.64,w*.66),(w*.92,w*.96),(w*.87,w*.89),(w*.66,w*.72),(.0012,.0015)],'porcelain',18)
            node('Finger tip '+str(j+1)+' '+str(s),knuckle,end)
        thumb=node('Thumb '+str(s),hand,(s*.033,-.029,.018));rig['thumbs'].append(thumb)
        tube(thumb,'Opposable thumb',[(0,.008,0),(0,0,0),(s*.010,-.011,.004),(s*.017,-.022,.013),(s*.014,-.032,.019),(s*.010,-.038,.020)],
             [(.004,.004),(.015,.016),(.016,.015),(.014,.014),(.011,.010),(.002,.002)],'porcelain',22)
        shoe=rig['ankles'][side]
        knee=rig['knees'][side]
        ankle_offset=np.array((0,-.124,-.082))
        tube(knee,'Sock calf',[np.zeros(3),ankle_offset*.33,ankle_offset*.73,ankle_offset],
             [(.049,.048),(.060,.058),(.053,.052),(.043,.043)],'sock',34)
        tube(rig['legs'][side],'Stocking above knee',[(0,0,0),(0,-.078,.043),(0,-.155,.082)],
             [(.060,.061),(.062,.059),(.050,.049)],'sock',34)
        part(shoe,'Rounded Mary Jane','shoe',(0,-0.04300,.039),(.079,.053,.107))
        part(shoe,'Ivory instep','sock',(0,-0.01300,.041),(.063,.035,.077))
        part(shoe,'Toe cap','shoe',(0,-0.03700,.091),(.075,.041,.061))
        part(shoe,'Shoe strap','cuff',(0,0.00300,.040),(.069,.011,.024),(0,0,s*5))
        part(shoe,'Patent leather shine','finLight',(-.020,-0.02400,.135),(.021,.0045,.0065),(0,0,-8))
        part(shoe,'Shoe opening welt','cuff',(0,-0.00800,.058),(.057,.009,.020))
        part(shoe,'Sole welt','sole',(0,-0.07400,.041),(.078,.013,.106))
        part(shoe,'Stacked heel','sole',(0,-0.08000,-.021),(.060,.015,.034))
        part(shoe,'Shoe buckle','embroidery',(s*.058,-0.00100,.047),(.012,.013,.009))
    # A continuous stock arcs below the mantle. The blades unfold in different depth
    # planes so the rear lobe clears the hair and the near lobe can be seen in profile.
    tail=rig['tail']
    root=np.array([.088,-.038,-.140])
    tube(tail,'Tail stock',[(-.110,.008,-.012),(-.060,-.018,-.052),(.012,-.049,-.093),root],
         [(.051,.047),(.053,.048),(.046,.042),(.037,.033)],'tailBlue',34)
    for k,(tip,width,bow) in enumerate([((.203,.181,-.380),.075,(-.020,.022,-.007)),
                                         ((.334,.057,-.305),.069,(.004,-.025,.019))]):
        end=np.array(tip);d=end-root;mid=root+.50*d+np.array(bow)
        tube(tail,'Whale fluke '+str(k),[root,root+.24*d,mid,root+.81*d,end],
             [(.025,.024),(.66*width,.027),(width,.030),(.52*width,.020),(.002,.003)],'tailBlue',36)
        for sign in (-1,1):
            ridge=np.array([0,0,sign*.021])
            tube(tail,'Raised fluke rib',[root+ridge*.3,mid+ridge,end-.08*d+ridge*.15],
                 [(.003,.003),(.004,.004),(.001,.001)],'finLight',16)
