# A minimal skinned humanoid (one mesh + an armature with Blender-style bone names, arms in a T-pose, vertex groups
# named after the bones), exported as the game wants a hand-made operator: for tools/tests/skinned.test.ts.
#   blender -b -P tools/tests/fixtures/make-skinned.py
import bpy, bmesh, os

bpy.ops.wm.read_factory_settings(use_empty=True)
# name: (head, tail, parent, box half-size) — Blender coordinates (Z up, the model faces +Y = the game's −Z)
B = {
    'pelvis':      ((0, 0, 0.95), (0, 0, 1.05), None, (0.15, 0.09, 0.08)),
    'spine':       ((0, 0, 1.05), (0, 0, 1.25), 'pelvis', (0.16, 0.1, 0.1)),
    'spine.002':   ((0, 0, 1.25), (0, 0, 1.45), 'spine', (0.18, 0.11, 0.1)),
    'neck':        ((0, 0, 1.45), (0, 0, 1.72), 'spine.002', (0.09, 0.1, 0.13)),
    'upper_arm.L': ((-0.21, 0, 1.40), (-0.51, 0, 1.40), 'spine.002', (0.15, 0.05, 0.05)),
    'forearm.L':   ((-0.51, 0, 1.40), (-0.75, 0, 1.40), 'upper_arm.L', (0.12, 0.045, 0.045)),
    'hand.L':      ((-0.75, 0, 1.40), (-0.85, 0, 1.40), 'forearm.L', (0.05, 0.03, 0.04)),
    'upper_arm.R': ((0.21, 0, 1.40), (0.51, 0, 1.40), 'spine.002', (0.15, 0.05, 0.05)),
    'forearm.R':   ((0.51, 0, 1.40), (0.75, 0, 1.40), 'upper_arm.R', (0.12, 0.045, 0.045)),
    'hand.R':      ((0.75, 0, 1.40), (0.85, 0, 1.40), 'forearm.R', (0.05, 0.03, 0.04)),
    'thigh.L':     ((-0.09, 0, 0.93), (-0.09, 0, 0.48), 'pelvis', (0.07, 0.07, 0.22)),
    'shin.L':      ((-0.09, 0, 0.48), (-0.09, 0, 0.05), 'thigh.L', (0.06, 0.06, 0.21)),
    'thigh.R':     ((0.09, 0, 0.93), (0.09, 0, 0.48), 'pelvis', (0.07, 0.07, 0.22)),
    'shin.R':      ((0.09, 0, 0.48), (0.09, 0, 0.05), 'thigh.R', (0.06, 0.06, 0.21)),
}

arm_data = bpy.data.armatures.new('rig')
arm = bpy.data.objects.new('rig', arm_data)
bpy.context.scene.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode='EDIT')
for name, (h, t, parent, _) in B.items():
    e = arm_data.edit_bones.new(name)
    e.head, e.tail = h, t
    if parent:
        e.parent = arm_data.edit_bones[parent]
        e.use_connect = tuple(arm_data.edit_bones[parent].tail) == h
bpy.ops.object.mode_set(mode='OBJECT')

me = bpy.data.meshes.new('body')
body = bpy.data.objects.new('body', me)
bpy.context.scene.collection.objects.link(body)
bm = bmesh.new()
groups = {}
for name, (h, t, _, s) in B.items():
    c = [(a + b) / 2 for a, b in zip(h, t)]
    r = bmesh.ops.create_cube(bm, size=2)
    for v in r['verts']:
        v.co = (c[0] + v.co.x * s[0], c[1] + v.co.y * s[1], c[2] + v.co.z * s[2])
    groups[name] = r['verts']
bm.verts.index_update()
idx = {n: [v.index for v in vs] for n, vs in groups.items()}
bm.to_mesh(me)
bm.free()
col = me.color_attributes.new('Col', 'BYTE_COLOR', 'CORNER')
for d in col.data:
    d.color = (0.6, 0.5, 0.4, 1)
for name, ids in idx.items():
    body.vertex_groups.new(name=name).add(ids, 1.0, 'REPLACE')
body.parent = arm
body.modifiers.new('Armature', 'ARMATURE').object = arm

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'skinned_humanoid.glb')
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_skins=True, export_yup=True, export_apply=False, export_animations=False, export_draco_mesh_compression_enable=False)
print('wrote', out)
