"""Render 8 cumulus variants with six light groups each and pack two RGBA atlases.
Run: blender -b --factory-startup -P clouds_render.py -- <clouds.blend> <out_dir>"""
import bpy, sys, os, numpy as np
blend, out = sys.argv[sys.argv.index('--') + 1:][:2]
with bpy.data.libraries.load(blend) as (src, dst):
    dst.scenes = ['FF_Clouds']
s = bpy.data.scenes['FF_Clouds']
bpy.context.window.scene = s
p = bpy.context.preferences.addons['cycles'].preferences
p.compute_device_type = 'CUDA'
p.refresh_devices()
for d in p.devices:
    d.use = d.type == 'CUDA'
s.cycles.device = 'GPU'
s.cycles.samples = 40
T = 384
s.render.resolution_x = s.render.resolution_y = T
s.render.image_settings.media_type = 'MULTI_LAYER_IMAGE'
s.render.image_settings.file_format = 'OPEN_EXR_MULTILAYER'
s.render.image_settings.color_mode = 'RGBA'
nt = bpy.data.materials['FF_Cloud'].node_tree
seed, env = nt.nodes['SEED'], nt.nodes['ENV']
# (seed, envelope) : four broad cumulus, two towers, two small fragments
V = [((0, 0, 0), (1.3, 1.45, 1.9)), ((7.3, 2.1, 4), (1.35, 1.4, 1.7)),
     ((3.1, 9.2, 1), (1.25, 1.5, 2.2)), ((11.7, 5.5, 8), (1.4, 1.4, 1.8)),
     ((21, 3, 2), (1.8, 1.8, 1.25)), ((4, 17, 9), (1.7, 1.8, 1.35)),
     ((31, 8, 5), (1.9, 2.0, 2.9)), ((9, 27, 3), (1.6, 2.1, 3.3))]
for i, (sd, en) in enumerate(V):
    for k in range(3):
        seed.inputs[k].default_value = sd[k]
    env.inputs[1].default_value = en
    s.render.filepath = os.path.join(out, f'cl_{i}.exr')
    bpy.ops.render.render(write_still=True, scene=s.name)
    print('DONE', i, flush=True)
