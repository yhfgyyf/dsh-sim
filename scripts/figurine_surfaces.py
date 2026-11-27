"""Reconstruct the rigged figure from the original dsh-pet turnaround."""
from io import BytesIO
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.spatial import Delaunay

# Layout measurements use a 900 px wide annotation canvas. Sampling below uses
# the original 1920 px image. The three cameras share their vertical scale.
SCALE = .00575
CENTER = 185
GROUND = 424
VIEWS = ((52, 67, 324, 427), (344, 67, 574, 427), (582, 67, 843, 427))
PIVOTS = {
    'head': (185, 255, 0),
    'ahoge': (178, 97, .25),
    'dress': (185, 275, 0),
    'left arm': (146, 277, .017),
    'right arm': (221, 277, .017),
    'left shoe': (165, 393, .092),
    'right shoe': (206, 393, .092),
    'tail': (253, 359, -.208),
}
# Overlapping collars and cuffs are deliberately buried inside the neighbouring
# mesh. The shoulder and thigh origins are inside the overlap.
FRONT = {
    'ahoge': [(78,65),(180,67),(195,83),(188,98),(158,98),(126,115),(104,109)],
    'dress': [(148,262),(214,262),(223,280),(220,300),(228,321),(242,335),
              (251,349),(258,365),(275,379),(264,390),(231,402),(139,404),
              (108,395),(94,382),(109,363),(117,347),(128,327),(141,309),
              (143,291)],
    'left arm': [(146,270),(158,283),(153,303),(141,315),(129,330),
                 (130,341),(122,345),(112,340),(112,332),(123,314),(139,287)],
    'right arm': [(213,272),(223,275),(227,294),(234,309),(253,324),
                  (256,336),(249,344),(239,344),(234,332),(223,320),(214,306)],
    'left shoe': [(142,392),(184,394),(183,426),(142,426)],
    'right shoe': [(182,392),(223,392),(224,426),(182,426)],
    'tail': [(252,346),(258,336),(272,317),(282,321),(286,336),
             (282,346),(303,349),(315,357),(310,365),(286,372),(260,367)],
}
def world(x, y):
    return (np.asarray(x) - CENTER) * SCALE, .125 + (GROUND - np.asarray(y)) * SCALE


def rounded_mask(rgb):
    # Dark contours enclose the ivory lace. Fill those interiors while
    # retaining the significant negative space around the loose hair curls.
    rgb = rgb.astype(np.int16)
    lines = (rgb.max(2)-rgb.min(2) > 14) | (rgb.min(2) < 211)
    mask = ndimage.binary_fill_holes(ndimage.binary_closing(lines, iterations=1))
    labels, count = ndimage.label(mask)
    area = np.bincount(labels.ravel(), minlength=count+1)
    return mask & (area[labels] >= 160)


class Sculpt:
    def __init__(self, reference):
        self.image = np.asarray(Image.open(reference).convert('RGB'))
        self.scale = self.image.shape[1] / 900
        self.views = []
        self.atlas = Image.new('RGB', (1200, 1580))
        for i, box in enumerate(VIEWS):
            x0,y0,x1,y1 = (round(n*self.scale) for n in box)
            rgb = self.image[y0:y1,x0:x1].copy()
            mask = rounded_mask(rgb)
            yy,xx=np.mgrid[y0:y1,x0:x1]/self.scale
            empty=(rgb.min(2)>242)&((rgb.max(2)-rgb.min(2))<8)
            if i==0:
                gaps=((yy<109)&(xx<175))|((yy>239)&(yy<362)&((xx<113)|(xx>269)))
            elif i==1:
                gaps=((yy<119)&(xx<427))|((yy>250)&(yy<373)&(xx>523))
            else:
                gaps=(yy>235)&(yy<356)&((xx<640)|(xx>782))
            mask &= ~(empty&gaps)
            if i==2:
                # The drawing puts the tail on the same screen side in both
                # front and rear. A single physical tail turns with the rig;
                # fill the patch hidden by the illustrated rear tail with hair.
                paint=Image.new('L',(rgb.shape[1],rgb.shape[0]))
                ImageDraw.Draw(paint).polygon(
                    [(round(a*self.scale)-x0,round(b*self.scale)-y0) for a,b in
                     [(747,366),(749,341),(762,322),(775,323),(781,339),
                      (780,352),(808,353),(829,362),(817,373),(790,385),(761,390)]],
                    fill=255)
                remove=np.asarray(paint)>0
                mirror=np.clip(np.rint((1420-xx)*self.scale-x0).astype(int),0,rgb.shape[1]-1)
                rows=np.broadcast_to(np.arange(len(rgb))[:,None],remove.shape)
                rgb[remove]=rgb[rows[remove],mirror[remove]]
            yo, xo = (i//2)*790, (i%2)*600
            self.views.append((rgb, mask, x0, y0, xo, yo))
        self.pieces = {}
        rgb, mask, *_ = self.views[0]
        for key, coords in FRONT.items():
            self.pieces[key] = self.polygon(coords) & mask
        # The locks bridge behind the torso. Extend the hidden part of the
        # mane so the back stays continuous even when the dress moves.
        head = mask.copy()
        _, y = self.coordinates(0)
        head &= y < 378
        head &= ~self.pieces['ahoge']
        head &= ~self.pieces['tail']
        self.pieces['head'] = head
        self.bridge = head & (y > 265) & (self.pieces['dress'] |
            self.pieces['left arm'] | self.pieces['right arm'])

        # Use the original pixels in every view. Extend edge colours into the
        # unused white backdrop so bilinear texture filtering preserves lace.
        for i, (rgb, mask, x, y, xo, yo) in enumerate(self.views):
            self.atlas.paste(Image.fromarray(self.pad(rgb, mask, trim=i!=0)), (xo, yo))
        self.atlas.paste(self.blink(rgb=self.views[0][0]), (600,790))
        self.rear_width, self.rear_center = self.bounds(2, self.views[2][1], smoothing=14)
        self.side_width, self.side_center = self.bounds(1, self.views[1][1])

    def coordinates(self, view):
        _, mask, x, y, *_ = self.views[view]
        yy, xx = np.mgrid[:mask.shape[0], :mask.shape[1]]
        return (xx+x)/self.scale, (yy+y)/self.scale

    def polygon(self, points):
        _, mask, x, y, *_ = self.views[0]
        im = Image.new('L', (mask.shape[1], mask.shape[0]))
        ImageDraw.Draw(im).polygon([(round(a*self.scale)-x, round(b*self.scale)-y)
                                    for a,b in points], fill=255)
        return np.asarray(im) > 128

    def uv(self, view, x, y):
        _, mask, off_x, off_y, xo, yo = self.views[view]
        px = np.clip(x*self.scale-off_x, 0, mask.shape[1]-1)
        py = np.clip(y*self.scale-off_y, 0, mask.shape[0]-1)
        return np.column_stack(((xo+px+.5)/self.atlas.width, (yo+py+.5)/self.atlas.height))

    def bounds(self, view, mask, smoothing=5):
        xx, yy = self.coordinates(view)
        good = mask.any(axis=1)
        left = np.where(mask,xx,np.inf).min(axis=1)[good]
        right = np.where(mask,xx,-np.inf).max(axis=1)[good]
        y = yy[good,0]
        return ((y, ndimage.gaussian_filter1d((right-left)/2, smoothing)),
                (y, ndimage.gaussian_filter1d((left+right)/2, smoothing)))

    @staticmethod
    def pad(rgb, mask, trim=False):
        if trim:
            # Keep the drawn contour inside the silhouette. Side and rear
            # geometry can extend just past it, where dark blue is a cleaner
            # continuation than the gray antialiasing against the page.
            inner=ndimage.binary_erosion(mask,iterations=9)
            index=ndimage.distance_transform_edt(~inner,return_distances=False,return_indices=True)
            rgb=np.where(mask[:,:,None],rgb,rgb[index[0],index[1]])
            return rgb
        index = ndimage.distance_transform_edt(~mask, return_distances=False, return_indices=True)
        return rgb[index[0],index[1]]

    def blink(self, rgb):
        pic = Image.fromarray(self.pad(rgb, self.views[0][1]))
        _, _, x, y, *_ = self.views[0]
        pen = ImageDraw.Draw(pic)

        def pt(a, b):
            return round(a*self.scale)-x, round(b*self.scale)-y

        # Eyelids are painted over the original eye area only. The original
        # face, lash line elsewhere, and headgear remain pixel registered.
        for c in (145, 214):
            pen.rounded_rectangle((*pt(c-13,213),*pt(c+13,248)),
                                  radius=round(6*self.scale),fill='#ffe9e1')
            pen.arc((*pt(c-14,218),*pt(c+14,238)), 11, 169, '#33264b', width=6)
            pen.line((pt(c-13,229),pt(c-17,224)), fill='#33264b', width=5)
        return pic

    def jpeg(self):
        out = BytesIO()
        self.atlas.save(out, 'JPEG', quality=96, subsampling=0, optimize=True)
        return out.getvalue()

    def surface(self, name):
        mask = self.pieces[name]
        distance = ndimage.distance_transform_edt(mask)
        edge = mask & ~ndimage.binary_erosion(mask)
        ey, ex = np.nonzero(edge)
        step = 11 if name=='head' else 8
        tiles = (ey//4)*(mask.shape[1]+1)+ex//4
        _, sample = np.unique(tiles, return_index=True)
        gy,gx = np.mgrid[step//2:mask.shape[0]:step,step//2:mask.shape[1]:step]
        inside = distance[gy,gx] > step*.5
        points = np.vstack((np.column_stack((ex[sample],ey[sample])),
                            np.column_stack((gx[inside],gy[inside]))))
        if name=='head':
            x,y = self.coordinates(0)
            ry,rx = np.where(mask & (abs(x-183) < 12) & (abs(y-254) < 9))
            points = np.vstack((points, np.column_stack((rx[::4],ry[::4]))))
            for level in (5,13):
                by,bx=np.where(abs(distance-level)<.75)
                tiles=(by//6)*(mask.shape[1]+1)+bx//6
                _, pick=np.unique(tiles,return_index=True)
                points=np.vstack((points,np.column_stack((bx[pick],by[pick]))))
        points=np.unique(points,axis=0)
        triangles=Delaunay(points).simplices
        a,b,c=(points[triangles[:,i]] for i in range(3))
        keep=np.ones(len(triangles),dtype=bool)
        smooth_mask=ndimage.maximum_filter(mask,size=3)
        for p in ((a+b+c)/3,(a+b)/2,(b+c)/2,(a+c)/2):
            ix,iy=np.rint(p).astype(int).T
            keep &= smooth_mask[iy,ix]
        triangles=triangles[keep]
        used,inv=np.unique(triangles,return_inverse=True)
        triangles=inv.reshape((-1,3))
        xp,yp=points[used].T
        xx,yy=self.coordinates(0)
        px,py=xx[yp,xp],yy[yp,xp]
        wx,wy=world(px,py)
        ax,ay,az=PIVOTS[name]
        ox,oy=world(ax,ay)
        lw,lc=self.bounds(0,mask)
        span=np.maximum(1,np.interp(py,*lw))
        center=np.interp(py,*lc)
        side_half=np.interp(py,*self.side_width)
        side_mid=np.interp(py,*self.side_center)
        side_front=(447-side_mid+side_half)*SCALE
        side_back=(447-side_mid-side_half)*SCALE

        def bump(cx,cy,rx,ry):
            return np.exp(-((px-cx)/rx)**2-((py-cy)/ry)**2)

        if name=='head':
            xd=np.clip(abs(px-center)/span,0,1)
            roundness=np.sqrt(1-xd**2.5)
            middle=side_back*.63+side_front*.37
            face_z=middle+(side_front-middle)*roundness
            # Sculpt the cheeks and lapping bangs. Follow the side drawing
            # at the nose. Lower hair is carried behind the costume.
            cheeks=.432-.000085*(px-183)**2+.027*bump(181,250,16,12)
            facial=bump(182,243,62,23)
            face_z+=(cheeks-face_z)*facial
            # Register the visible ornaments in depth as well as X/Y. In the
            # side drawing the bow and wing fin sit behind the cheek plane.
            bow=np.maximum(bump(251,196,24,17),bump(106,198,24,17))
            fin=np.maximum(bump(286,223,29,13),bump(84,225,29,13))
            face_z+=(-.105-face_z)*bow
            face_z+=(-.19-face_z)*fin
            band=np.maximum(bump(112,138,21,34),bump(245,138,25,41))
            face_z+=(.17-.0016*(py-105)-face_z)*band*.74
            hidden=np.clip((py-265)/26,0,1)
            face_z=face_z*(1-hidden) + (-.21+.095*roundness)*hidden
            rear_z=middle+(side_back-middle)*roundness
            rear_z=np.minimum(rear_z,face_z-.042)
            rear_z+=.016*np.sin((px-center)/11+py/57)*roundness
            rear_x=np.interp(py,*self.rear_center)-(px-center)/span*np.interp(py,*self.rear_width)
            border=np.clip((xd-.55)/.45,0,1)*.66
            back_x=(711-(px-CENTER))*(1-border)+rear_x*border
            back_y=py
        else:
            shape=np.sqrt(np.clip(distance[yp,xp] / distance.max(),0,1))
            if name=='dress':
                skirt=np.clip((py-286)/112,0,1)
                depth=.190+.130*skirt
                row_depth=ndimage.gaussian_filter1d(distance.max(axis=1),2.5)
                slice_round=np.sqrt(np.clip(distance[yp,xp]/np.maximum(row_depth[yp],1),0,1))
                face_z=.069+(side_front-.057)*slice_round
                face_z+=.028*np.sin((px-185)/6+.02*py)*skirt*shape
                rear_z=-.044-depth*shape*.89
                lower=np.clip((py-375)/17,0,1)
                rear_z+=(-.05+(side_back+.050)*slice_round-rear_z)*lower
                back_x=711-(px-CENTER)
                back_y=py
            elif name=='tail':
                face_z=az+.09*shape
                rear_z=az-.12*shape-.012
                back_x=px
                back_y=py
            elif name=='ahoge':
                curve=(447-(377+(px-125)*.92))*SCALE
                face_z=curve+.033*shape
                rear_z=curve-.033*shape
                back_x=px
                back_y=py
            else:
                depth=.111 if 'shoe' in name else .079
                face_z=az+depth*shape
                rear_z=az-depth*shape-.022
                back_x=px
                back_y=py

        # Both surfaces meet at a rounded rim. Do not extrude the frontal
        # cutout as a thick wall, particularly around the free hair strands.
        bevel=np.sqrt(np.clip((distance[yp,xp]-1)/17,0,1))
        center_z=(face_z+rear_z)/2
        half_depth=.002+(face_z-rear_z)*.5*bevel
        face_z=center_z+half_depth
        rear_z=center_z-half_depth
        vertices=np.vstack((np.column_stack((wx-ox,wy-oy,face_z-az)),
                            np.column_stack((wx-ox,wy-oy,rear_z-az))))
        count=len(px)
        front=triangles[:,[0,2,1]]
        edges=np.concatenate((front[:,[0,1]],front[:,[1,2]],front[:,[2,0]]))
        _, first, counts=np.unique(np.sort(edges,axis=1),axis=0,return_index=True,return_counts=True)
        q,r=edges[first[counts==1]].T
        faces=np.vstack((front,triangles+count,np.column_stack((r,q,q+count)),
                         np.column_stack((r,q+count,r+count))))
        normals=np.zeros_like(vertices)
        a,b,c=(vertices[faces[:,i]] for i in range(3))
        cross=np.cross(b-a,c-a)
        for i in range(3):
            np.add.at(normals,faces[:,i],cross)
        normals/=np.maximum(1e-8,np.linalg.norm(normals,axis=1,keepdims=True))
        front_uv=self.uv(0,px,py)
        rear_uv=self.uv(2 if name in ('head','dress') else 0,back_x,back_y)
        if name=='head':
            # Repaint the occluded bridge with rear hair, then project the
            # profile drawing onto the rounded lateral surfaces.
            bridge=self.bridge[yp,xp]
            front_uv[bridge]=self.uv(2,back_x[bridge],py[bridge])
        uv=np.vstack((front_uv,rear_uv))
        # The contour wall gets the corresponding depth in the side drawing.
        # Separate its UV vertices from the frontal paint.
        seam,indices=np.unique(faces[len(front)*2:],return_inverse=True)
        ps=seam%count
        wall_uv=front_uv[ps]
        faces=np.vstack((faces[:len(front)*2],indices.reshape(-1,3)+len(vertices)))
        vertices=np.vstack((vertices,vertices[seam]))
        normals=np.vstack((normals,normals[seam]))
        uv=np.vstack((uv,wall_uv))
        # Retain a second projection for the profile. Sampling it on the
        # whole curved mesh keeps a single bow and coherent hair strands.
        sx=447-(vertices[:,2]+az)/SCALE
        sy=np.concatenate((py,py,py[ps]))
        side_uv=uv if name=='ahoge' else self.uv(1,sx,sy)
        return vertices,normals,uv,side_uv,faces.ravel(),px,py
