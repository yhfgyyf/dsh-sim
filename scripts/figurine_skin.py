"""Bind the Blender-retopologized Hunyuan surface to Xixi's gesture joints."""
import numpy as np


def ease(value, start, end):
    t = np.clip((value-start)/(end-start), 0, 1)
    return t*t*(3-2*t)


def weights(positions, bones, anchors):
    x,y,z = positions.T
    distance_x = abs(x)
    regions = {}
    coverage = np.zeros(len(positions), dtype=float)

    def assign(name, amount):
        # Precedence keeps the hands with their sleeves, even when a sleeve
        # overlaps the silhouette of the long hair.
        regions[name] = amount * (1-coverage)
        coverage[:] += regions[name]

    hair_tip = ease(y,.37,.54)
    tail = ease(x,.35,.59)*ease(y,.40,.47)*ease(y,.675,.525)*ease(z,.12,-.23)
    assign('tail',tail)
    cowlick = ease(y,1.96,2.08)*ease(x,.04,-.14)*ease(z,-.10,.17)
    assign('ahoge',cowlick)
    for side, name in ((-1,'left'),(1,'right')):
        shoulder = np.array(anchors[name+' shoulder'])
        palm = np.array(anchors[name+' palm'])
        limb = palm-shoulder
        fraction=np.sum((positions-shoulder)*limb,axis=1)/np.dot(limb,limb)
        axis=shoulder+np.clip(fraction,0,1.03)[:,None]*limb
        radial=np.linalg.norm(positions-axis,axis=1)
        amount=ease(radial,.149,.071)*ease(fraction,-.16,.32)*ease(y,.54,.615)
        amount *= ease(z,-.041,.097)*ease(x*side,.175,.276)
        fold=ease(fraction,.35,.70)
        assign(name+' elbow',amount*fold)
        # Use the unclaimed remainder so both bones sum to the sleeve mask.
        upper=amount*(1-fold)/np.maximum(1-amount*fold,1e-9)
        assign(name+' shoulder',upper)
        shoe=ease(y,.436,.320)*ease(x*side,-.01,.041)*ease(z,-.172,.032)
        assign(name+' shoe',shoe)
    lower_hair=ease(z,-.145,-.35)*hair_tip
    loose_curls=ease(distance_x,.36,.49)*ease(z,.126,-.11)*hair_tip
    head=np.maximum.reduce((ease(y,.985,1.259),lower_hair,loose_curls))
    assign('head',head)
    assign('skirt',ease(y,.82,.49))
    regions['body']=1-coverage
    # glTF supports four influences here. Choose the largest and renormalize.
    all_weights=np.column_stack([regions[name] for name in bones])
    order=np.argsort(-all_weights,axis=1)[:,:4]
    keep=np.take_along_axis(all_weights,order,axis=1)
    keep/=keep.sum(axis=1)[:,None]
    return order, keep
