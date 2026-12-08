#!/usr/bin/env python3
"""
Normalizes a TripoSR mesh into FortStrike's vehicle frame and decimates it for mobile.

  python normalize_mesh.py <in.glb> <out.glb> --dims L W H --turn K [--faces 24000]

TripoSR output: Z-up, object oriented however the photo framed it (often diagonal), inside-out
winding (negative volume) with our marching-cubes backend, ~100k faces with per-vertex colour.

Game frame: +Y up, +Z forward, +X = up x forward, ground at y = 0, centred on X/Z.
 1. flip winding if the signed volume is negative;
 2. forward axis = principal axis of the vertices projected on the ground (XY) plane, then turned by
    K x 90 degrees (`--turn`, chosen per vehicle by comparing previews of all four candidates: single-view
    reconstructions are depth-compressed, so length and width can look alike and the front/back can't be
    inferred from geometry alone);
 3. proper rotation (det = +1, no mirroring) into the game frame;
 4. NON-uniform scale to the real length/width/height (`--dims`): single-photo depth is unreliable, the
    real dimensions are known; drop onto the ground;
 5. quadric decimation, then vertex colours re-sampled from the full-resolution mesh.
"""
import argparse

import fast_simplification
import numpy as np
import trimesh
from scipy.spatial import cKDTree

ap = argparse.ArgumentParser()
ap.add_argument('src')
ap.add_argument('dst')
ap.add_argument('--dims', type=float, nargs=3, required=True, metavar=('L', 'W', 'H'))
ap.add_argument('--turn', type=int, default=0)
ap.add_argument('--keep-main', action='store_true', help='drop disconnected fragments smaller than 10%% of the largest piece')
ap.add_argument('--faces', type=int, default=24000)
a = ap.parse_args()

m = trimesh.load(a.src, force='mesh')
colors = np.asarray(m.visual.vertex_colors)[:, :4].copy()
if a.keep_main:
    parts = m.split(only_watertight=False)
    biggest = max(len(c.faces) for c in parts)
    keep = [c for c in parts if len(c.faces) >= 0.1 * biggest]
    # carry colours through: map each kept vertex back to the original by position
    from scipy.spatial import cKDTree as _T
    tree = _T(m.vertices)
    merged = trimesh.util.concatenate(keep)
    _, idx = tree.query(merged.vertices)
    colors = colors[idx]
    m = merged
if m.volume < 0:
    m.invert()

v = m.vertices - m.vertices.mean(0)
xy = v[:, :2]
evals, evecs = np.linalg.eigh(np.cov(xy.T))
f = evecs[:, np.argmax(evals)]  # unit forward in old XY plane
ang = np.arctan2(f[1], f[0]) + a.turn * np.pi / 2
fx, fy = float(np.cos(ang)), float(np.sin(ang))
R = np.array([[-fy, fx, 0.0], [0.0, 0.0, 1.0], [fx, fy, 0.0]])  # rows: new X, Y, Z
assert abs(np.linalg.det(R) - 1) < 1e-6
p = v @ R.T

L, W, H = a.dims
ext = p.max(0) - p.min(0)
p *= np.array([W / ext[0], H / ext[1], L / ext[2]])
p[:, 0] -= (p[:, 0].max() + p[:, 0].min()) / 2
p[:, 2] -= (p[:, 2].max() + p[:, 2].min()) / 2
p[:, 1] -= p[:, 1].min()

full = trimesh.Trimesh(p, m.faces, process=False)
target = min(1.0, a.faces / len(full.faces))
vs, fs = fast_simplification.simplify(full.vertices.astype(np.float32), full.faces.astype(np.int32), target_reduction=1 - target)
_, nearest = cKDTree(full.vertices).query(vs)
out = trimesh.Trimesh(vs, fs, vertex_colors=colors[nearest], process=True)
if out.volume < 0:
    out.invert()
out.export(a.dst, file_type='glb', include_normals=True)
ext = out.extents
print(f'{a.dst}: {len(out.faces)} faces, L={ext[2]:.2f} W={ext[0]:.2f} H={ext[1]:.2f}, watertight={out.is_watertight}')
