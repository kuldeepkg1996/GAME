# AI image-to-3D vehicle pipeline

The 8 real vehicles use 3D bodies reconstructed from their real photos (`src/assets/photos/*.jpg`)
with **[TripoSR](https://github.com/VAST-AI-Research/TripoSR)** (MIT licence, Stability AI × Tripo AI),
run locally. Results are committed in `assets-src/ai-meshes/` and turned into game models by
`npm run gen:assets`, so you only need this pipeline to regenerate them.

## Licence of the generated models

Each mesh is an adaptation of a CC BY-SA 4.0 photo, so it is shared under **CC BY-SA 4.0** with the same
attribution as its source photo (see "Photo credits" in the main README). Brand/model names remain
trademarks of their owners (see the note in `src/engine/vehicleCatalog.ts`).

## Steps (Apple Silicon, ~20 s per vehicle on an M4)

```sh
# 1. Environment (≈3.5 GB incl. model weights)
brew install uv
git clone --depth 1 https://github.com/VAST-AI-Research/TripoSR.git
uv venv -p 3.11 .venv && . .venv/bin/activate
uv pip install torch torchvision "omegaconf==2.3.0" "Pillow==10.1.0" "einops==0.7.0" \
  "transformers==4.35.0" "trimesh==4.0.5" "rembg[cpu]" huggingface-hub scikit-image "numpy<2" \
  onnxruntime fast-simplification
```

2. Two small TripoSR patches (no native builds needed):
   - `tsr/models/isosurface.py`: replace `torchmcubes.marching_cubes` with `skimage.measure.marching_cubes`
     and **remove** the `v_pos[..., [2, 1, 0]]` axis swap (scikit-image already returns array-index order).
   - `run.py`: import `xatlas` / `tsr.bake_texture` lazily inside `if args.bake_texture:` (we use vertex colours).

3. Reconstruct. Bikes: crop the photo first using `crop` from `manifest.json` (removes stands, placards and
   plinths that otherwise get fused into the mesh):

```sh
python run.py photo.jpg --device mps --output-dir out/<id> --model-save-format glb \
  --mc-resolution 256            # bikes: --mc-resolution 320 --foreground-ratio 0.9
```

4. Normalize into the game frame (Y-up, Z-forward, real dimensions, mobile triangle budget):

```sh
python scripts/ai3d/normalize_mesh.py out/<id>/0/mesh.glb assets-src/ai-meshes/<id>.glb \
  --dims L W H --turn <0..3 from manifest.json> --faces 24000 --keep-main
```

   `--turn` picks the forward direction. Single-photo depth is compressed, so length vs width and
   front vs back can't be inferred from geometry: render the four candidates and choose. `--dims`
   scales non-uniformly to the real dimensions from the catalog.

5. `npm run gen:assets` wraps each body with the game kit (autocannons, nitro flame node) and Draco-compresses it.

## Known limitations

- The side of the vehicle the photo didn't show is inferred, so it is softer and darker.
- Detail is "painterly" at close range; it reads well at gameplay camera distances.
- Wheels are part of the body (they don't spin or steer). Procedural fallbacks with animated wheels
  are used automatically if an `assets-src/ai-meshes/<id>.glb` file is missing.
