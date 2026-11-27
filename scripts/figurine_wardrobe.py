"""Turnaround-wrapped rounded hair locks, dressmaking and bonnet construction."""
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.interpolate import PchipInterpolator

S=.00575
def wx(x):return (np.asarray(x)-185)*S
def wy(y):return .125+(424-np.asarray(y))*S
def refuv(x,y):return np.stack(((2048+np.asarray(x)*1920/900)/4096,np.asarray(y)*1920/900/2048),axis=-1)

# Each color island is isolated before projection, so ink, skin and white trim
# never bleed around the back of a strand. Coordinates stay in the source drawing.
islands={'front':(45,65,327,388,0,0),'back':(581,80,846,395,900,0),'dress':(93,253,275,405,0,1080)}
def island_uv(key,x,y):
    x0,y0,x1,y1,left,top=islands[key]
    return np.stack(((left+4+3*np.clip(np.asarray(x)-x0,0,x1-x0-1))/4096,
                     (top+4+3*np.clip(np.asarray(y)-y0,0,y1-y0-1))/2048),axis=-1)

def paint_islands(atlas,ref):
    for kind,(x0,y0,x1,y1,ox,oy) in islands.items():
        yy,xx=np.mgrid[:3*(y1-y0),:3*(x1-x0)];x=x0+xx/3;y=y0+yy/3
        im=ref.transform((xx.shape[1],xx.shape[0]),Image.Transform.AFFINE,(1920/2700,0,x0*1920/900,0,1920/2700,y0*1920/900),Image.Resampling.BICUBIC)
        rgb=np.asarray(im).astype(float);r,g,b=rgb.transpose(2,0,1)
        if kind!='dress':
            mask=(b>r+23)&(b>g+13)&(r>40)&(r<161)
            if kind=='front':
                mask&=~((y>207)&(y<252)&(((x>124)&(x<163))|((x>193)&(x<237))))
                mask&=~((y>265)&(x>125)&(x<239))
                mask&=~((x>250)&(y>310))
            else:
                mask&=~((x>745)&(y>312))
                mask&=(y<365)
            ids=ndimage.distance_transform_edt(~mask,return_distances=False,return_indices=True)
            fill=rgb[tuple(ids)]
            blurred=ndimage.gaussian_filter(fill,(7,7,0))
            local=np.where(mask[:,:,None],rgb,blurred)
            ramp=np.clip((y-259)/99,0,1)
            ground=np.stack((72+24*ramp,86+44*ramp,144+47*ramp),axis=-1)
            strength=.76*np.ones_like(y)
            if kind=='front':
                upper=1-np.clip((y-184)/25,0,1)
                outer=np.clip((abs(x-182)-44)/34,0,1)
                strength*=np.maximum(upper,.08+.80*outer*mask)
                # Restrained longitudinal highlights stay inside the designed locks.
                ground+= (2.2*np.sin(x*.19+y*.025)+1.2*np.cos(x*.43-y*.06))[:,:,None]
            im=Image.fromarray(np.uint8(np.clip(strength[:,:,None]*local+(1-strength[:,:,None])*ground,0,255)))
        else:
            # Repeating navy fabric outside the dress is painted separately from the white apron.
            half=np.interp(y,[253,274,314,337,354,380,402],[11,31,24,39,55,86,83])
            mask=(abs(x-184)<half)&(y>264)&((r<222)|(b-r>13)|((abs(x-184)<38)&(y>269)))
            ids=ndimage.distance_transform_edt(~mask,return_distances=False,return_indices=True)
            im=Image.fromarray(np.uint8(rgb[tuple(ids)]))
        atlas.paste(im,(ox+4,oy+4))

    # Cylindrical mantle UVs give the unseen side a continuous painted base.
    h,w=312,1536
    yy,xx=np.mgrid[:h,:w]; angle=xx/(w-1)*2*np.pi;py=100+yy/(h-1)*270
    lower=np.clip((py-261)/100,0,1); sheen=np.sin(angle*8+lower*2)*1.8+np.cos(angle*3)*2.4
    base=np.stack((70+29*lower+sheen,85+44*lower+sheen,146+44*lower+sheen),axis=-1)
    side=np.sin(angle);rear=np.clip((-np.cos(angle)-.31)/.51,0,1)
    sample_x=711-side*np.interp(py,[100,140,210,300,370],[18,66,83,80,63])
    src=np.asarray(ref);xi=np.int32(sample_x*1920/900);yi=np.int32(py*1920/900)
    colors=src[yi,xi].astype(float);r,g,b=colors.transpose(2,0,1)
    valid=(b>r+20)&(b>g+12)&(g<163)&(r>32)
    valid&=~((py<150)&(np.abs(sample_x-711)>52))
    valid&=~((py>318)&(sample_x>745))
    weight=ndimage.gaussian_filter(valid.astype(float),1.3)*valid*rear*.86
    im=Image.fromarray(np.uint8(np.clip(base*(1-weight[:,:,None])+colors*weight[:,:,None],0,255)))
    atlas.paste(im,(2,1720))

    # A hand-drawn lace repeat follows the band all the way around, including profile views.
    lace=Image.new('RGB',(816,246),'#fff3e9');draw=ImageDraw.Draw(lace)
    for cx in range(0,817,136):
        for phase in np.arange(5)*2*np.pi/5:
            points=[]
            for theta in np.linspace(0,2*np.pi,36):
                length=14+10.5*np.cos(theta);width=5.0*np.sin(theta)
                points.append((cx+length*np.cos(phase)-width*np.sin(phase),
                    103+length*np.sin(phase)+width*np.cos(phase)))
            draw.line(points+[points[0]],fill='#d7bfd2',width=3)
        draw.ellipse((cx-3,100,cx+3,106),fill='#c5a27c')
        path=[(cx+x,158-22*np.sin(np.pi*x/136)) for x in range(137)]
        draw.line(path,fill='#dccada',width=3)
        for x in range(10,136,20):draw.ellipse((cx+x,133,cx+x+4,137),fill='#d0bdd2')
    atlas.paste(lace,(2220,1740))

def wardrobe(rig,api):
    from figurine_character import normals,strip_grid,swept,face_profile
    face=face_profile()
    node,part,emit,_=api
    center=np.array([0,1.124,.041]);origin=np.array([0,.98,0])
    hair=rig['hair']; head=rig['head'];body=rig['body']
    def surface(joint,name,p,f,color,uv=None):
        p=np.asarray(p);f=np.asarray(f)
        if joint==hair or (joint==head and name.startswith(('Crown','Bangs','Temple lock','Cheek curl','Gathered embroidered','Indigo headband','Stitched binding'))):
            anchor=rig['hair_pos'] if joint==hair else center
            world=p+anchor
            x,y=world[:,0],world[:,1]
            # Silhouette guides on the crown, cheek locks, shoulders and lower waves.
            levels=[.38,.52,.65,.77,.87,1.05,1.22,1.40,1.63,1.83,2.03,2.13]
            left=np.interp(y,levels,[.00,.065,.025,.055,.020,.054,.030,.012,.028,.023,.002,0])
            right=np.interp(y,levels,[.00,-.020,-.008,.020,.063,.032,.025,-.023,-.037,-.045,-.047,0])
            edge=np.clip((abs(x)-.24)/.27,0,1)
            p=p.copy();p[:,0]+=edge*np.where(x<0,left,right)
        return emit(joint,name,p,f,color,normals(p,f),uv)
    def lock(name,levels,joint=head,back=False):
        # Elliptical sections meet in rounded tips; thickness follows the lock's own width.
        # Each row provides image Y, image left/right and front depth in world space.
        levels=np.array(levels,float)
        y=np.linspace(levels[0,0],levels[-1,0],max(23,int((levels[-1,0]-levels[0,0])*.8)))
        left,right,depth=PchipInterpolator(levels[:,0],levels[:,1:],axis=0)(y).T
        phi=np.linspace(0,2*np.pi,48,endpoint=False);rows=[]; uvs=[]
        for py,l,r,z in zip(y,left,right,depth):
            width=(r-l)*.5*S
            xx=(l+r)*.5+(r-l)*.5*np.sin(phi)
            # Camera-facing hairs hug the curved forehead from temple to temple.
            crown_curve=np.sqrt(np.maximum(.065,1-(wx(xx)/.566)**2))
            face_z=z+(.45*(crown_curve-1) if not back else 0)
            if not back:
                side_recede=np.clip((abs(wx(xx))-.178)/.158,0,1)*np.clip((py-174)/44,0,1)
                face_z-=.224*side_recede
            thickness=np.minimum(width*.48,.070)
            # Keep cheek locks on the surface of the fitted face at the temples.
            # Otherwise skin breaks through a lock between the eye and the ear.
            if not back and 177<py<270:
                rx,rz,cz=face(py)
                sine=(wx(xx)-wx(180.3))/rx
                cosine=np.sqrt(np.maximum(0,1-sine*sine))
                skin=cz+rz*cosine+.037*np.exp(-((py-250)/13)**2)*cosine**1.7
                skin+=.035*np.exp(-((py-265)/6.8)**2)*cosine**1.4
                face_z=np.where(abs(sine)<1,np.maximum(face_z,skin+.006+thickness),face_z)
            zz=face_z+thickness*(np.cos(phi)-1)
            rows.append(np.column_stack((wx(xx),np.full(len(xx),wy(py)),zz)))
            uvs.extend(island_uv('back',711-wx(xx)/S,py+xx*0) if back else island_uv('front',xx,py+xx*0))
        # y levels are top to bottom.
        p=np.array(rows).reshape(-1,3);f=strip_grid(rows)[:,::-1]
        off=rig['hair_pos'] if joint==hair else center
        return surface(joint,name,p-off,f,'atlas',uvs)
    # The crown and rear mane share the same section ring where they meet.
    # The bottom edge waves in height and width so the back reads as locks.
    profile=np.array([(102,.012,.06,.015),(106,.148,.19,-.16),(117,.275,.30,-.33),(138,.402,.37,-.46),
          (165,.492,.42,-.52),(193,.519,.389,-.53),(216,.511,.23,-.51),(243,.496,-.065,-.48),
          (270,.484,-.105,-.47),(300,.491,-.145,-.49),(326,.487,-.15,-.49),
          (344,.454,-.165,-.475),(356,.408,-.156,-.436),(362,.291,-.21,-.385),(367,.010,-.265,-.283)])
    phi=np.linspace(0,2*np.pi,145,endpoint=True)
    levels=np.linspace(102,367,142);values=PchipInterpolator(profile[:,0],profile[:,1:],axis=0)(levels)
    rows=[];uv=[]
    for py,(rx,front,rear) in zip(levels,values):
        band=np.clip((py-282)/79,0,1)**2
        rear-=np.interp(py,[102,120,160,210,250,282,315,340,357,367],[0,.014,.065,.082,.12,.169,.191,.175,.154,.132])
        rx*=1+np.interp(py,[102,128,175,220,270,300,343,367],[.03,.12,.075,.05,.10,.075,.025,0])
        x=rx*np.sin(phi)*(1+.039*band*np.cos(7*phi));z=(front+rear)/2+(front-rear)*np.cos(phi)/2
        z-=.018*band*np.cos(9*phi+.3);vary=py+band*(4*np.cos(7*phi)+2*np.cos(12*phi)+7.5*np.maximum(-np.cos(phi),0))
        rows.append(np.column_stack((x,wy(vary),z)))
        uv.extend(np.stack(((2+phi/(2*np.pi)*1535)/4096,(1720+(np.clip(vary,100,370)-100)/270*311)/2048),axis=-1))
    # A single gently bending surface spans the crown; no moving horizontal cuts.
    p=np.array(rows).reshape(-1,3);f=strip_grid(rows,False)[:,::-1]
    surface(head,'Crown and long rear mantle',p-center,f,'atlas',uv)
    # An underlock runs behind the visible fringe but in front of the temple.
    # Its inside edge ends outside the artwork's lash at each measured height.
    lock('Temple lock · underlayer',[(185,100,106,.35),(201,98,118,.42),
         (219,100,124,.43),(232,104,126,.44),(242,114,131,.44),
         (248,123,132,.42),(254,132,134,.39)])
    lock('Bangs · left sweep',[(110,175,179,.237),(122,145,185,.370),(152,116,174,.476),(183,103,163,.538),(210,103,142,.552),(232,102,126,.532),(247,109,128,.508),(257,120,137,.470),(261,132,133,.445)])
    lock('Bangs · right sweep',[(110,184,186,.240),(122,181,214,.373),(150,188,241,.488),(185,198,257,.536),(209,208,259,.541),(225,226,256,.526),(245,227,252,.512),(255,219,242,.487),(259,222,223,.455)])
    lock('Bangs · central forelock',[(110,179,181,.250),(126,158,200,.390),(159,151,206,.499),(186,151,203,.546),(208,155,201,.570),(221,162,197,.568),(228,171,194,.558),(234,187,189,.539)])
    lock('Bangs · fine left tip',[(157,155,156,.480),(185,151,158,.551),(212,155,165,.577),(228,165,173,.558),(234,173,173.6,.53)])
    for s in (-1,1):
        def mir(coords):
            if s==1:return coords
            return [(y,365-r,365-l,z) for y,l,r,z in coords]
        lock('Temple lock '+str(s),mir([(128,222,224,.372),(160,231,250,.493),(201,244,263,.500),(229,241,261,.503),
              (250,235,257,.466),(259,222,253,.45),(264,219,231,.409),(265,221,222,.390)]))
        lock('Cheek curl '+str(s),mir([(213,242,244,.34),(232,240,257,.36),(252,243,258,.34),
              (270,238,253,.34),(282,237,251,.32),(290,240,251,.31),(292,250,253,.29)]))
        lock('Long side wave '+str(s),mir([(195,255,258,.09),(230,246,264,.08),(263,247,277,.03),
              (288,250,290,.00),(312,260,301,-.065),(330,272,303,-.104),(343,278,300,-.105),
              (351,283,306,-.115),(353,298,311,-.119),(349+9,310,310.6,-.125)]),hair,True)
        lock('Outer swept lock '+str(s),mir([(235,258,259,-.135),(265,265,273,-.162),(287,280,290,-.176),
              (305,293,308,-.196),(319,300,313,-.207),(332,294,308,-.210),(344,283,297,-.222),
              (349,273,287,-.215),(350,272,273,-.209)]),hair,True)
        lock('Lower tapered lock '+str(s),mir([(281,251,255,-.126),(308,249,275,-.116),
              (334,248,282,-.151),(350,254,284,-.143),(359,264,287,-.157),
              (365,274,278,-.172)]),hair,True)
    # Arc across the crown. The transverse white ribbon has a gathered, scalloped edge.
    t=np.linspace(-1,1,177);a=t*np.pi*.49
    band_center=np.column_stack((.546*np.sin(a)+.012,1.401+.589*np.cos(a),-.018+.129*np.cos(a)))
    radial=np.column_stack((np.sin(a),np.cos(a),t*0));rows=[]
    for i,(c,r) in enumerate(zip(band_center,radial)):
        scallop=.5+.5*np.cos(t[i]*np.pi*13)
        c=c+r*.019+[0,0,.079+.102*abs(t[i])**3]
        rows.append([c+r*.010+[0,0,-.070],c+r*(.029+.025*scallop)+[0,0,-.093],
              c+r*(.041+.032*scallop)+[0,0,-.036],c+r*(.030+.023*scallop)+[0,0,.008],
              c+r*.010+[0,0,.042],c-r*.010+[0,0,.040],c-r*.014+[0,0,-.059]])
    # Split the UV at every repeat; independent loops avoid interpolation across a wrap.
    q=np.array(rows);positions=[];coords=[];faces=[]
    for i in range(len(rows)-1):
        repeat0,repeat1=i/44,(i+1)/44
        lo=repeat0%1;hi=1 if repeat1%1==0 else repeat1%1
        block=np.stack((q[i],q[i+1]));start=len(positions)
        positions.extend(block.reshape(-1,3))
        for u in (lo,hi):
            coords.extend([((2220+815*u)/4096,(1740+v)/2048) for v in [230,176,136,85,28,7,240]])
        faces.extend(strip_grid(block)+start)
    surface(head,'Gathered embroidered lace headband',np.asarray(positions)-center,faces,'atlas',coords)
    for name,offset,color,r in [('Indigo headband',.036,'cuff',.016),('Stitched binding',.048,'embroidery',.004)]:
        p,f=swept(band_center+radial*.019+[0,0,.079+offset],[(r,r)]*len(t),16);surface(head,name,p-center,f,color)
    for j in range(19):
        i=round((j+.5)*len(t)/19);c=band_center[i]+radial[i]*.055+[0,0,.079]
        part(head,'Embroidered lace pearl','white',c-center+[0,0,.014],(.008,.010,.007))
    # Cowlick is round in profile and narrows to its swept tip.
    pts=np.array([[-.034,1.976,.111],[-.019,2.027,.108],[-.036,2.090,.115],[-.094,2.126,.104],
        [-.167,2.122,.101],[-.228,2.080,.103],[-.277,2.019,.127],[-.289,1.967,.151],[-.279,1.934,.155]])
    pts[:,0]*=1.16
    pts[:,2]=[.111,.116,.152,.204,.270,.329,.381,.408,.415]
    tt=np.linspace(0,len(pts)-1,90);path=PchipInterpolator(range(len(pts)),pts,axis=0)(tt)
    rad=np.interp(tt,range(len(pts)),[.013,.020,.021,.022,.024,.021,.016,.010,.001])
    p,f=swept(path,np.stack((rad,rad*.80),axis=1),24);surface(rig['spout'],'Whale spout forelock',p-rig['spout_pos'],f,'hairInk')
    for s in (-1,1):
        # Thin outer curls describe a distinct S in both orthographic views.
        for label,coords,radii in [
            ('Temple ribbon',[(.457,1.36,-.095),(.499,1.25,-.134),(.582,1.12,-.231),(.637,1.005,-.331),(.650,.945,-.402),(.611,.887,-.438),(.575,.910,-.447)],[.013,.024,.029,.025,.017,.010,.001]),
            ('Curled ocean tip',[(.434,.91,-.37),(.500,.802,-.45),(.576,.687,-.529),(.601,.581,-.574),(.637,.533,-.626),(.690,.526,-.660),(.718,.537,-.671),(.723,.567,-.660)],[.013,.047,.066,.064,.041,.025,.014,.001])]:
            coords=np.asarray(coords);coords[:,0]=s*coords[:,0]+.017
            t=np.linspace(0,len(coords)-1,76);path=PchipInterpolator(range(len(coords)),coords,axis=0)(t)
            r=PchipInterpolator(range(len(coords)),radii)(t)
            q,faces=swept(path,np.stack((r,r*.73),axis=1),26)
            surface(hair,label,q-rig['hair_pos'],faces,'waveBlue' if label=='Curled ocean tip' else 'hairDeep')
        # A side-facing lock fills the space behind the ear where the garment is visible.
        sidepath=np.array([[s*.393,1.36,-.10],[s*.377,1.22,-.094],[s*.363,1.03,-.088],
             [s*.396,.85,-.064],[s*.414,.70,-.056],[s*.457,.615,-.105],[s*.506,.631,-.142]])
        path=PchipInterpolator(range(len(sidepath)),sidepath,axis=0)(np.linspace(0,len(sidepath)-1,48))
        rr=np.interp(np.linspace(0,6,48),range(7),[.014,.065,.099,.102,.077,.043,.001])
        p,f=swept(path,np.stack((rr,rr*.67),axis=1),28);surface(hair,'Swept nape lock',p-rig['hair_pos'],f,'hairDeep')
        # The fin runs backwards as well as outwards, giving the three-quarter and profile views a blade.
        base=np.array([s*.510+.012,1.383,.270])
        axis=np.linspace(0,1,40);phi=np.linspace(0,2*np.pi,32,endpoint=False);rows=[]
        for u in axis:
            c=base+np.array([s*(.026+.218*u),-.049-.138*u+.043*u*u,-.01-.325*u])
            fullness=np.sin(np.pi*u)**.68
            w=.076*fullness+.002
            scallop=.016*fullness*(.5+.5*np.cos(8*np.pi*u))
            lower=np.maximum(-np.sin(phi),0)
            rows.append(c+np.stack((phi*0,np.sin(phi)*w-scallop*lower**2,
                                   np.cos(phi)*(.40*w)),axis=1))
        q=np.array(rows).reshape(-1,3);f=strip_grid(rows)
        # One continuous two-colour fin. Split the material at the fold without
        # opening the mesh or placing a string of beads along its lower edge.
        for underside,color in ((False,'hairInk'),(True,'lace')):
            sectors=np.sin(phi+np.pi/len(phi))<-.34
            selected=np.tile(np.repeat(sectors==underside,2),len(axis)-1)
            surface(head,'Scalloped fin edge' if underside else 'Indigo fin with pale underside',
                    q-center,f.reshape(-1,3)[selected],color)
        # Offset the front-facing bow from the fringe along the temple tangent.
        knot=base+[-s*.022,.027,.063]
        # The temple binding runs from inside the hair to the knot and the fin root.
        band_end=band_center[-1 if s==1 else 0]+[0,0,.157]
        for target in (knot,base+[s*.034,-.053,-.019]):
            points=[base+[-s*.115,.035,-.164],band_end,(band_end+target)/2+[s*.009,0,0],target]
            p,f=swept(points,[(.030,.021),(.031,.022),(.027,.021),(.020,.017)],24)
            surface(head,'Temple ribbon binding',p-center,f,'hairInk')
        across=np.array([s*.79,0,-.61]);out=np.array([s*.61,0,.79])
        for k in (-1,1):
            q=[knot+k*across*a+out*z+[0,y,0] for a,z,y in [(.002,.005,0),(.034,.016,.002),(.067,.012,.009),(.080,.005,.015)]]
            p,f=swept(q,[(.009,.009),(.024,.017),(.050,.020),(.034,.010)],28)
            surface(head,'Pinched satin bow loop',p-center,f,'bowBlue')
            tip=[knot+k*across*a+out*.009+[0,-y,0] for a,y in [(.006,.006),(.027,.036),(.054,.073)]]
            p,f=swept(tip,[(.011,.005),(.020,.007),(.006,.003)],20);surface(head,'Bow ribbon tail',p-center,f,'bowBlue')
        part(head,'Bow enamel stud','embroidery',knot-center+out*.027,(.020,.020,.015))
        part(head,'Sculpted ear','porcelain',np.array([s*.316,1.202,.128])-center,(.077,.097,.059),(3,0,s*-9))
        part(head,'Ear concha','blush',np.array([s*.372,1.208,.131])-center,(.012,.052,.029))
    # Tailored dress: continuous bodice, flared hem, a separate apron and ruffled lining.
    def garment_depth(py):
        return np.interp(py,[261,278,306,315,332,350,370,386,400],[.03,.045,.053,.035,.048,.080,.115,.150,.105])
    def cloth(name,controls,fold,kind):
        levels=np.array(controls)
        py0=np.linspace(levels[0,0],levels[-1,0],max(24,int((levels[-1,0]-levels[0,0])*1.3)))
        vals=PchipInterpolator(levels[:,0],levels[:,1:],axis=0)(py0)
        phi=np.linspace(0,2*np.pi,145,endpoint=True);rows=[];uv=[]
        for py,(rx,rz,cz) in zip(py0,vals):
            hem=np.clip((py-321)/56,0,1);fl=1+fold*np.cos(14*phi+.4)*hem
            x=rx*fl*np.sin(phi);z=cz+rz*fl*np.cos(phi)
            z+=garment_depth(py)*np.maximum(np.cos(phi),0)**1.45
            # The sides of the skirt sit higher than the front, as in the turnaround.
            y=py-8.4*hem*(np.sin(phi)**2)+(.9*np.cos(15*phi)*hem if kind=='lace' else 0)
            rows.append(np.column_stack((x,wy(y),z)))
            if kind=='lace':
                # Keep the ruffle band within the reference lace on both sides.
                u=2220+815*phi/(2*np.pi)
                v=1740+np.interp(py,[382,386,394,400],[5,34,154,224])
                uv.extend(np.column_stack((u/4096,np.full(len(phi),v/2048))))
                continue
            else:
                u=185+x/S
                v=y
                if kind=='skirt':
                    # Prevent printing the apron twice or carrying a frontal apron around the back.
                    u=np.where((abs(u-185)<44)&(v<365),np.where(u>=185,235,130),u)
            uv.extend(island_uv('dress',u,v))
        q=np.asarray(rows).reshape(-1,3);faces=strip_grid(rows,False)[:,::-1]
        j=body if kind=='bodice' else rig['skirt'];off=origin if j==body else rig['skirt_pos']
        surface(j,name,q-off,faces,'atlas',uv)
    cloth('Whalebone bodice and collar',[(261,.072,.067,.081),(266,.134,.096,.093),(276,.188,.133,.084),
        (294,.192,.134,.083),(310,.154,.143,.084),(320,.173,.141,.077)],.01,'bodice')
    cloth('Brocade bell skirt',[(308,.153,.148,.068),(317,.171,.158,.067),(333,.258,.205,.066),
        (352,.352,.238,.071),(372,.423,.258,.063),(385,.467,.271,.055),(388,.465,.273,.054)],.032,'skirt')
    cloth('Gathered lace hem',[(382,.435,.256,.055),(386,.459,.269,.055),(391,.473,.277,.055),
        (397,.465,.270,.055),(400,.446,.262,.055)],.046,'lace')
    phi=np.linspace(0,2*np.pi,193)
    wave=1+.046*np.cos(14*phi+.4)
    edge_y=399.3-8.4*np.sin(phi)**2+1.15*np.cos(15*phi)
    edge=np.column_stack((.448*wave*np.sin(phi),wy(edge_y),
         .055+.263*wave*np.cos(phi)+garment_depth(400)*np.maximum(np.cos(phi),0)**1.45))
    p,f=swept(edge,[(.005,.005)]*len(phi),10)
    surface(rig['skirt'],'Lace hem piping',p-rig['skirt_pos'],f,'embroidery')
    # Convex embroidered apron. ruffle strips wrap the true outside contour.
    py=np.linspace(312,367,65);w=PchipInterpolator([312,317,324,342,351,359,365,367],[22,29,34,39,36,28,14,1])(py)
    u=np.linspace(-1,1,73);rows=[];uv=[]
    for y,width in zip(py,w):
        x=183.2+width*u
        rx,rz,zc=[np.interp(y,[308,317,333,352,372],[v0,v1,v2,v3,v4]) for v0,v1,v2,v3,v4 in [
            (.153,.171,.258,.352,.423),(.148,.158,.205,.238,.258),(.068,.067,.066,.071,.063)]]
        theta=np.arcsin(np.clip(wx(x)/rx,-.98,.98))
        h=zc+rz*(1+.032*np.cos(14*theta+.4)*np.clip((y-321)/56,0,1))*np.cos(theta)+.021+garment_depth(y)*np.maximum(np.cos(theta),0)**1.45
        rows.append(np.column_stack((wx(x),wy(y)+u*0,h+np.cos(6*u)*.001)))
        uv.extend(refuv(x,y+u*0))
    q=np.array(rows).reshape(-1,3);f=strip_grid(rows,False)[:,::-1]
    surface(rig['skirt'],'Whale embroidered apron',q-rig['skirt_pos'],f,'atlas',uv)
    for side in (-1,1):
        edge=np.array(rows)[:,0 if side<0 else -1,:].copy()
        p,f=swept(edge,[(.007,.011)]*len(edge),16);surface(rig['skirt'],'Apron rolled edge',p-rig['skirt_pos'],f,'lace')
    for s in (-1,1):
        for j in (-1,1):
            part(rig['skirt'],'Skirt ribbon','embroidery',(s*.286+j*.025,-.226,.230),(.030,.023,.011),(0,0,j*22),'leaf')
