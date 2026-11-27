"""Author Xixi's miniature and dialogue performances as a self-contained glTF 2.0 GLB."""
import json
import math
import struct
import numpy as np
from figurine_character import build_character, normals, texture_atlas, swept
from scipy.spatial.transform import Rotation
from figurine_contact import rest_hand, GRIP, PEN_GRIP
from figurine_motion import animate
from pathlib import Path
from io import BytesIO
from PIL import Image

TAU = math.tau
scene = dict(asset={'version': '2.0', 'generator': 'DSH SIM miniature studio'}, scene=0,
             scenes=[{'nodes': [0]}], nodes=[], meshes=[], materials=[], skins=[], animations=[],
             buffers=[], bufferViews=[], accessors=[])
binary = bytearray()
shapes, meshes = {}, {}
palette = dict(ocean='263661', indigo='394f87', blue='5877aa', foam='fff4cf', skin='ffdabd',
               mint='8cdcc9', jade='51aeaa', ink='202a46', iris='167b87', light='80e8d6',
               blush='f6a69b', coral='f07d71', sun='ffd465', brass='c99347', leather='6d4553',
               paper='f5e5c7', teal='548a94', white='fffcf1', periwinkle='879bdf',
               salmon='ffab96', porcelain='ffe6d8', uniform='283153', cuff='222945', lace='fff1e4',
               embroidery='d6ba91', skirtShade='282d51', shoe='34344d', sole='26253b', sock='fff1e8',
               tailBlue='698bcb', finLight='9fb5e1', hairDeep='4c619d', hairInk='46588d', bowBlue='79a9d1', waveBlue='7292d0')

def accessor(rows, fmt, kind, target=None):
    flat = [v for row in rows for v in row]
    while len(binary) % 4:
        binary.append(0)
    start = len(binary)
    binary.extend(struct.pack('<' + fmt * len(flat), *flat))
    view = dict(buffer=0, byteOffset=start, byteLength=len(binary)-start)
    if target:
        view['target'] = target
    i = len(scene['bufferViews'])
    scene['bufferViews'].append(view)
    number = float if fmt == 'f' else int
    a = dict(bufferView=i, componentType={'f':5126,'H':5123}[fmt], count=len(rows), type=kind,
             min=[number(min(column)) for column in zip(*rows)],
             max=[number(max(column)) for column in zip(*rows)])
    if kind == 'MAT4':
        del a['min'], a['max']
    scene['accessors'].append(a)
    return len(scene['accessors'])-1

def unit(v):
    length = math.sqrt(sum(n*n for n in v)) or 1
    return [n/length for n in v]

def meshdata(name, pos, norms, indices):
    shapes[name] = (accessor(pos,'f','VEC3',34962), accessor(norms,'f','VEC3',34962),
                    accessor([(i,) for i in indices],'H','SCALAR',34963))

def surface(name, profile, seg=20):
    pts, norms, triangles = [], [], []
    for i,(r,y) in enumerate(profile):
        lo,hi = profile[max(0,i-1)],profile[min(len(profile)-1,i+1)]
        for j in range(seg):
            c,s=math.cos(TAU*j/seg),math.sin(TAU*j/seg)
            pts.append([r*c,y,r*s])
            norms.append(unit([(hi[1]-lo[1])*c,lo[0]-hi[0],(hi[1]-lo[1])*s]))
    for i in range(len(profile)-1):
        for j in range(seg):
            a=i*seg+j; b=i*seg+(j+1)%seg
            triangles.extend([a,a+seg,b,b,a+seg,b+seg])
    meshdata(name,pts,norms,triangles)

surface('pebble',[(math.sin(math.pi*i/12),-math.cos(math.pi*i/12)) for i in range(13)])
# Curved ring, facing the viewer along +Z.
p,n,ix=[],[],[]
for i in range(32):
    a=TAU*i/32
    for j in range(8):
        b=TAU*j/8; c,s=math.cos(a),math.sin(a)
        p.append([(1+.13*math.cos(b))*c,(1+.13*math.cos(b))*s,.13*math.sin(b)])
        n.append([c*math.cos(b),s*math.cos(b),math.sin(b)])
        u=i*8+j;v=((i+1)%32)*8+j;w=i*8+(j+1)%8;q=((i+1)%32)*8+(j+1)%8
        ix.extend([u,v,w,w,v,q])
meshdata('ring',p,n,ix)

def faceted(name, triangles):
    pts, normals = [], []
    for a,b,c in triangles:
        u=[y-x for x,y in zip(a,b)]; v=[y-x for x,y in zip(a,c)]
        normal=unit([u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]])
        pts.extend((a,b,c)); normals.extend([normal]*3)
    meshdata(name,pts,normals,list(range(len(pts))))

def badge(name, rim, peak):
    tris=[]
    for i,a in enumerate(rim):
        b=rim[(i+1)%len(rim)]
        tris.extend([([0,0,peak],[*a,0],[*b,0]),([0,0,-peak],[*b,0],[*a,0])])
    faceted(name,tris)
badge('star',[(math.cos(math.pi/2+i*TAU/10)*(1 if i%2==0 else .50),
               math.sin(math.pi/2+i*TAU/10)*(1 if i%2==0 else .50)) for i in range(10)],.26)
badge('leaf',[(-.95,.35),(-.38,-.48),(.55,-.54),(1,.47),(0,.14)],.47)
badge('card',[(-1,-.88),(-.88,-1),(.88,-1),(1,-.88),(1,.88),(.88,1),(-.88,1),(-1,.88)],.11)

def quat(rot):
    a,b,c=[math.radians(i)/2 for i in rot]
    x,y,z=math.sin(a),math.sin(b),math.sin(c); X,Y,Z=math.cos(a),math.cos(b),math.cos(c)
    return [x*Y*Z-X*y*z,X*y*Z+x*Y*z,X*Y*z-x*y*Z,X*Y*Z+x*y*z]

def node(name, parent=None, pos=(0,0,0), scale=(1,1,1), rot=(0,0,0), shape=None, color=None):
    obj=dict(name=name,translation=list(pos),scale=list(scale),rotation=quat(rot))
    if shape:
        key=(shape,color)
        if key not in meshes:
            v,no,idx=shapes[shape]
            meshes[key]=len(scene['meshes'])
            scene['meshes'].append(dict(name=shape+' '+color,primitives=[dict(
                attributes={'POSITION':v,'NORMAL':no},indices=idx,material=list(palette).index(color))]))
        obj['mesh']=meshes[key]
    i=len(scene['nodes']);scene['nodes'].append(obj)
    if parent is not None:
        scene['nodes'][parent].setdefault('children',[]).append(i)
    return i

def part(parent,name,color,pos,scale,rot=(0,0,0),shape='pebble'):
    return node(name,parent,pos,scale,rot,shape,color)

for label,value in palette.items():
    rgb=[int(value[i:i+2],16)/255 for i in (0,2,4)]
    linear=[v/12.92 if v<=.04045 else ((v+.055)/1.055)**2.4 for v in rgb]
    scene['materials'].append(dict(name=label,doubleSided=True,
        pbrMetallicRoughness=dict(baseColorFactor=linear+[1],metallicFactor=0,roughnessFactor=.68)))

asset_dir=Path(__file__).resolve().parents[1]/'assets/model'
atlas=texture_atlas(asset_dir)
texture_material = len(scene['materials'])
scene['materials'].append(dict(name='Xixi baked albedo',doubleSided=True,pbrMetallicRoughness=dict(
    baseColorFactor=[1,1,1,1],baseColorTexture={'index':0},metallicFactor=0,roughnessFactor=.78)))

def attached_mesh(joint, name, primitive, **placement):
    index = node(name, joint, **placement)
    scene['nodes'][index]['mesh'] = len(scene['meshes'])
    scene['meshes'].append(dict(name=name, primitives=[primitive]))
    return index

def primitive(pos, normals, indices, material):
    return dict(attributes={'POSITION':accessor(pos,'f','VEC3',34962),
                            'NORMAL':accessor(normals,'f','VEC3',34962)},
                indices=accessor([(i,) for i in indices],'H','SCALAR',34963),
                material=material)

origin=np.array((0,.98,0))
root=node('Xixi')
body=node('Breathing',root,origin)
head_pos=np.array((0,1.124,.041))
head=node('Hood and face',body,head_pos-origin)
spout=node('Ahoge',head,np.array((-.034,1.976,.111))-head_pos)
skirt=node('Dress and apron',body,np.array((0,.692,.07))-origin)
tail=node('Whale tail',body,np.array((.359,.502,-.277))-origin)
knees=[];ankles=[];upper=[]; legs=[];arms=[];elbows=[];hands=[];shoulders=[];elbow_vectors=[];palm_vectors=[]
hair_pos=np.array((0,1.48,-.11))
hair=node('Long locks',head,hair_pos-head_pos)
lip=node('Lip purse',head,(-.027,1.098-head_pos[1],.429-head_pos[2]))
for sign in (-1,1):
    shoulder=np.array((sign*.195,1.014,.129))
    elbow_vec=np.array((sign*.076,-.159,.030)); palm_vec=np.array((sign*.075,-.147,.030))
    arm=node('Sleeve joint',body,shoulder-origin)
    upper.append(node('Upper sleeve',arm))
    elbow=node('Elbow',upper[-1],elbow_vec)
    palm=node('Palm',elbow,palm_vec)
    scene['nodes'][palm]['rotation']=rest_hand(palm_vec,sign).as_quat().tolist()
    leg=node('Boot joint',body,np.array((sign*.110,.504,.085))-origin)
    knee=node('Knee',leg,(0,-.155,.082))
    ankle=node('Ankle',knee,(0,-.124,-.082))
    knees.append(knee);ankles.append(ankle)
    arms.append(arm);elbows.append(elbow);hands.append(palm);legs.append(leg)
    shoulders.append(shoulder);elbow_vectors.append(elbow_vec);palm_vectors.append(palm_vec)
rig=dict(root=root,body=body,head=head,spout=spout,skirt=skirt,tail=tail,hair=hair,hair_pos=hair_pos,lip=lip,
         skirt_pos=np.array((0,.692,.07)),spout_pos=np.array((-.034,1.976,.111)),upper=upper,arms=arms,
         legs=legs,knees=knees,ankles=ankles,elbows=elbows,palms=hands,shoulders=shoulders,elbow_vectors=elbow_vectors,palm_vectors=palm_vectors,
         digits=[[],[]],knuckles=[[],[]],thumbs=[])
joints=[body,head,lip,*upper,*elbows,*hands]
parents={child:i for i,n in enumerate(scene['nodes']) for child in n.get('children',[])}
bind=[]
for i,n in enumerate(scene['nodes']):
    local=np.diag([1.,1.,1.,1.]);local[:3,3]=n['translation'];local[:3,:3]=Rotation.from_quat(n['rotation']).as_matrix()
    bind.append(bind[parents[i]]@local if i in parents else local)
scene['skins'].append(dict(joints=joints,skeleton=body,inverseBindMatrices=accessor(
    [np.linalg.inv(bind[j]).T.ravel() for j in joints],'f','MAT4')))
def emit(parent,name,p,f,color,n,uv):
    material=texture_material if color=='atlas' else list(palette).index(color)
    primitive_data=primitive(p,n,f.ravel(),material)
    if uv is not None:primitive_data['attributes']['TEXCOORD_0']=accessor(uv,'f','VEC2',34962)
    return attached_mesh(parent,name,primitive_data)

def skinned(p,tri,uv,closed_uv,delta,n):
    geom=primitive(p-head_pos,n,tri.ravel(),texture_material)
    lip=np.exp(-((p[:,0]+.027)/.028)**4-((p[:,1]-1.098)/.029)**4)*np.clip((p[:,2]-.32)/.08,0,1)
    purse=np.stack((-(p[:,0]+.027)*.34*lip,(p[:,1]-1.098)*.14*lip,.009*lip),axis=1)
    geom['targets']=[{'POSITION':accessor(d,'f','VEC3',34962)} for d in (delta,purse)]
    for name,coords,scale in [('head',uv,(1,1,1)),('Closed eyelids',closed_uv,(0,0,0))]:
        face=dict(geom,attributes=dict(geom['attributes'],TEXCOORD_0=accessor(coords,'f','VEC2',34962)))
        k=attached_mesh(head,name,face,scale=scale)
        scene['meshes'][-1].update(weights=[1,0],extras={'targetNames':['Resting smile','Pursed lips']})
        scene['nodes'][k]['weights']=[1,0]
        if name=='head':rig['eyes_open']=k
        else:rig['eyes_closed']=k;scene['nodes'][k]['name']='Blink'

def sleeve_mesh(p,f,side,w):
    ids=[joints.index(j) for j in (upper[side],elbows[side],hands[side])]
    geom=primitive(p,normals(p,f),f.ravel(),list(palette).index('uniform'))
    geom['attributes'].update(JOINTS_0=accessor(np.tile(ids+[0],(len(p),1)),'H','VEC4',34962),
          WEIGHTS_0=accessor(np.column_stack((w,np.zeros(len(p)))),'f','VEC4',34962))
    k=attached_mesh(root,'Tailored sleeve '+str(side),geom);scene['nodes'][k]['skin']=0
rig['sleeve_mesh']=sleeve_mesh
build_character(rig,(node,part,emit,skinned),asset_dir)
# Independent prop joints keep the hand anchors when a clip changes.
props={}
def prop(name,arm,x,y,z):
    joint=node(name,arm,(x,y,z),(0,0,0));props[name]=joint
    return joint
glass=prop('Glass',hands[1],*GRIP)
part(glass,'Magnifier stem','leather',(.034,.076,0),(.033,.114,.035),(0,0,-23))
part(glass,'Brass rim','brass',(.128,.265,0),(.154,.154,.14),shape='ring')
part(glass,'Lens bezel','sun',(.128,.265,.014),(.142,.142,.103),shape='ring')
for side in (-1,1):
    chart=prop('Chart '+str(side),hands[(side+1)//2],*GRIP)
    part(chart,'Chart edge','teal',(side*.025,.075,0),(.127,.164,.095),(0,0,-side*9),'card')
    part(chart,'Chart paper','paper',(side*.025,.075,.014),(.111,.149,.075),(0,0,-side*9),'card')
    part(chart,'Compass rose','jade',(side*.02,.085,.032),(.058,.058,.042),shape='star' if side==1 else 'ring')
    part(chart,'Card reverse','indigo',(side*.025,.075,-.011),(.111,.149,.05),(0,0,-side*9),'card')
star=prop('Medal',hands[1],*GRIP)
part(star,'Merit star','sun',(.04,.119,0),(.184,.184,.164),(0,0,8),'star')
part(star,'Medal jewel','coral',(.04,.118,.048),(.044,.044,.024))
book=prop('Journal',body,0,-.178,.326)
part(book,'Pages','paper',(0,0,0),(.164,.159,.138),(0,0,6),'card')
page=np.array([[-.137,-.131,.023],[-.143,-.121,.023],[-.143,.128,.023],[-.136,.138,.023],
               [.134,.138,.023],[.143,.128,.023],[.143,-.121,.023],[.136,-.131,.023],[0,0,.023]])
page_faces=np.array([(8,i,(i+1)%8) for i in range(8)])[:,::-1]
emit(book,'Writing surface',page,page_faces,'paper',normals(page,page_faces),None)
cover=node('Book hinge',book,(-.143,0,.019))
part(cover,'Coral logbook','coral',(.143,0,0),(.176,.174,.055),(0,0,6),'card')
part(cover,'Logbook clasp','sun',(.184,.03,.024),(.054,.055,.07),shape='star')
part(book,'Book spine','leather',(-.126,-.014,.010),(.013,.154,.02),(0,0,6))
for row in range(4):
    part(book,'Ruled writing paper','brass',(.009,.084-row*.038,.026),(.101,.002,.0015))
boat=prop('Boat',hands[1],*GRIP)
hull=np.array([[-.167,.087,0],[-.097,.006,.045],[.072,.006,.048],[.194,.104,0],
        [.066,.060,.062],[-.070,.057,.061],[-.097,.006,-.045],[.072,.006,-.048],
        [.066,.060,-.062],[-.070,.057,-.061],[0,.017,0]])
hull_faces=np.array([[0,1,5],[5,1,2],[5,2,4],[4,2,3],[0,9,6],[9,7,6],[9,8,7],
        [8,3,7],[0,5,10],[0,10,9],[5,4,10],[9,10,8],[4,3,10],[8,10,3],[1,6,7],[1,7,2]])
emit(boat,'Folded paper hull',hull,hull_faces,'paper',normals(hull,hull_faces),None)
part(boat,'Folded sail','foam',(.017,.088,-.017),(.080,.080,.054),(0,0,41),'card')
part(boat,'Mast','brass',(.058,.184,-.014),(.012,.101,.012))
part(boat,'Pennant','coral',(.11,.248,-.014),(.071,.040,.04),(0,0,-9),'leaf')

pencil=prop('Pencil',hands[1],*PEN_GRIP)
part(pencil,'Pencil shaft','sun',(0,.003,0),(.011,.108,.011))
p,f=swept([(0,-.082,0),(0,-.091,0),(0,-.110,0),(0,-.115,0)],
          [(.010,.010),(.010,.010),(.003,.003),(.00045,.00045)],16)
emit(pencil,'Sharpened pencil nib',p,f,'ink',normals(p,f),None)
shell=prop('Shell',hands[1],*GRIP)
rim=np.linspace(-1.11,1.11,65);radii=np.linspace(.012,1,20)
def shell_surface(inner):
    rows=[]
    for r in radii:
        edge=1+.038*np.cos(18*rim);x=.117*r*edge*np.sin(rim);y=.154*r*edge*np.cos(rim)
        z=(.041*np.sin(np.pi*r/1.6)+.004*np.cos(18*rim)*r)*(1 if not inner else .57)
        rows.append(np.column_stack((x+.022,y-.005,z-(.005 if inner else 0))))
    return np.asarray(rows)
outer=shell_surface(False);inside=shell_surface(True)
from figurine_character import strip_grid
for name,rows,col in [('Fluted scallop exterior',outer,'salmon'),('Scallop inner nacre',inside,'lace')]:
    p=rows.reshape(-1,3);f=strip_grid(rows,False)
    emit(shell,name,p,f,col,normals(p,f),None)
for angle in (-.70,-.33,0,.33,.70):
    i=np.argmin(abs(rim-angle));path=outer[2:,i]+[0,0,.002]
    p,f=swept(path,[(.0023,.0022)]*len(path),12);emit(shell,'Shell nacre rib',p,f,'foam',normals(p,f),None)
compass=prop('Compass',hands[1],*GRIP)
part(compass,'Compass case','brass',(.03,.106,0),(.134,.134,.052))
part(compass,'Compass dial','foam',(.03,.106,.045),(.107,.107,.019))
for j in range(8):
    angle=j*math.pi/4
    part(compass,'Compass graduation','ink',(.03+.083*math.sin(angle),.106+.083*math.cos(angle),.062),
         (.006,.013 if j%2==0 else .008,.003),(0,0,-j*45))
needle=node('Compass needle',compass,(.03,.106,.065))
part(needle,'Compass pointer','coral',(0,.01,0),(.026,.077,.018),(0,0,24),'leaf')
part(needle,'Compass pivot','jade',(0,0,.014),(.031,.031,.014))
bubbles=[]
for i,(x,y,z,radius) in enumerate(((.307,.029,.476,.089),(.522,.088,.357,.057),(.422,.224,.348,.047))):
    bubble=prop('Bubble '+str(i),head,-.027,1.10-head_pos[1],.438-head_pos[2])
    bubbles.append(bubble)
    part(bubble,'Sea bubble','periwinkle',(0,0,0),(radius,radius,radius))
    part(bubble,'Bubble glint','light',(-radius*.26,radius*.22,radius*.78),
         (radius*.41,radius*.37,radius*.23))
    part(bubble,'Tiny glint','foam',(-radius*.28,radius*.29,radius*.91),
         (radius*.16,radius*.15,radius*.11))

rig.update(cover=cover,needle=needle,bubbles=bubbles,props=props)
animate(rig,accessor,scene)
while len(binary)%4: binary.append(0)
face_atlas=atlas
compressed=BytesIO()
face_atlas.save(compressed,'JPEG',quality=94,subsampling=0,optimize=True)
tex=compressed.getvalue();offset=len(binary);binary.extend(tex)
image_view=len(scene['bufferViews']);scene['bufferViews'].append(dict(buffer=0,byteOffset=offset,byteLength=len(tex)))
scene['images']=[dict(name='Blender albedo and eyelids',bufferView=image_view,mimeType='image/jpeg')]
scene['textures']=[dict(source=0,sampler=0)];scene['samplers']=[dict(magFilter=9729,minFilter=9729,wrapS=33071,wrapT=33071)]
scene['buffers']=[{'byteLength':len(binary)}]
raw=json.dumps(scene,separators=(',',':')).encode()
raw+=b' '*(-len(raw)%4);binary.extend(b'\0'*(-len(binary)%4))
glb=struct.pack('<4sII',b'glTF',2,28+len(raw)+len(binary))+struct.pack('<I4s',len(raw),b'JSON')+raw+struct.pack('<I4s',len(binary),b'BIN\0')+binary
(asset_dir/'xixi.glb').write_bytes(glb)
print(f'{len(scene["nodes"])} nodes, {len(scene["animations"])} clips, {len(glb):,} bytes')
