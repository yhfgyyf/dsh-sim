"""Register original costume detail and blink paint on the Blender UVs."""
from pathlib import Path
import sys

import numpy as np
from PIL import Image
from scipy import ndimage

from figurine_surfaces import Sculpt, SCALE, CENTER, GROUND


def triangles(screen, faces, shape):
    height, width = shape
    for face in faces:
        points = screen[face]
        left, top = np.maximum(0, np.ceil(points.min(axis=0)).astype(int))
        right, bottom = np.minimum((width-1,height-1), np.floor(points.max(axis=0)).astype(int))
        if right < left or bottom < top:
            continue
        p, q, r = points
        a, b = q-p, r-p
        det = a[0]*b[1]-a[1]*b[0]
        if abs(det) < 1e-6:
            continue
        y,x = np.ogrid[top:bottom+1,left:right+1]
        x,y = x-p[0],y-p[1]
        u = (x*b[1]-y*b[0])/det
        v = (y*a[0]-x*a[1])/det
        keep=(u >= -1e-6)&(v >= -1e-6)&(u+v <= 1+1e-6)
        yy,xx=np.nonzero(keep)
        if len(yy):
            u,v=u[keep],v[keep]
            yield face, (yy+top,xx+left), np.column_stack((1-u-v,u,v))


def paint(base_path, data_path, source_path, output_path):
    mesh=np.load(data_path)
    data=mesh['positions']
    normal=mesh['normals']
    uv=mesh['uv']
    indices=mesh['indices'].reshape(-1,3)
    with Image.open(base_path) as base:
        paint=np.asarray(base.convert('RGB'),dtype=np.float32).copy()
    h,w=paint.shape[:2]
    coordinates=uv*np.array([w-1,h-1])
    positions=np.full((h,w,3),np.nan,dtype=np.float32)
    normals=np.zeros_like(positions)
    for ids, pix, bary in triangles(coordinates, indices, (h,w)):
        positions[pix]=bary@data[ids]
        normals[pix]=bary@normal[ids]
    valid=np.isfinite(positions[:,:,0])
    x,y,z=positions[valid].T
    nz=normals[valid][:,2]
    sculpt=Sculpt(source_path)
    rgb, mask, x0, y0, *_=sculpt.views[0]
    px=CENTER+x/SCALE
    py=GROUND-(y-.125)/SCALE
    query=[py*sculpt.scale-y0,px*sculpt.scale-x0]
    sampled=np.column_stack([ndimage.map_coordinates(rgb[:,:,c],query,order=1,mode='nearest')
                             for c in range(3)])
    base=paint[valid]
    red,green,blue=base.T
    fabric=np.clip((blue-red-12)/25,0,1)*np.clip((blue-green-8)/18,0,1)
    fabric*=np.clip((blue-38)/47,0,1)*np.clip((235-blue)/80,0,1)
    base+=fabric[:,None]*[4,10,17]
    lace=np.clip((base.min(axis=1)-182)/52,0,1)
    base+=lace[:,None]*[0,-3,-8]
    front=np.clip((nz-.36)/.44,0,1)**2
    # Register the heraldic apron panel to the actual woven front face. The
    # AI albedo is retained around the lace, contours and separate hair locks.
    panel=np.exp(-((px-184)/36)**8-((py-344)/14)**8)
    apron=front*panel*(z>.20)*np.clip((base.max(axis=1)-85)/67,0,1)
    open_face=sampled*apron[:,None]+base*(1-apron[:,None])
    paint[valid]=open_face
    dest=output_path.with_suffix('.png')
    Image.fromarray(np.uint8(np.clip(paint,0,255))).save(dest)

    # A second version changes only the eyes. Keep ink above the eyes and
    # place the eyelid marks inside the eye sockets of the rebuilt model.
    closed=open_face.copy()
    for center in (152,214):
        dx=(px-center)/14
        dy=(py-232)/11
        eye=np.clip((1-dx**2-dy**2)*3.3,0,1)*front*(z>.33)
        skin=np.tile(np.array([250.,231.,220.]),(len(px),1))
        lid=py-(231.1+3.6*dx**2)
        ink=np.exp(-(lid/1.05)**2)*np.clip((1-abs(dx))*4,0,1)
        skin=skin+(np.array([53.,42.,70.])-skin)*ink[:,None]
        closed += (skin-closed)*eye[:,None]
    paint[valid]=closed
    Image.fromarray(np.uint8(np.clip(paint,0,255))).save(
        dest.with_name(dest.stem+'-closed.png'))
    print(f'Registered {np.count_nonzero(apron>.25):,} apron texels and eyelids, {w}×{h} albedo')


if __name__=='__main__':
    paint(*map(Path,sys.argv[1:]))
