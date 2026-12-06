// A hand-made operator with an armature (tools/tests/fixtures/skinned_humanoid.glb: Blender bone names — pelvis, spine,
// spine.002, neck, upper_arm.L, forearm.L, hand.L, thigh.L, shin.L … — arms in a T-pose, one mesh skinned by vertex
// groups): its bones are matched to the rig's, the skeleton is measured from them, and the rig drives them in every
// stance (crouch bends the knees) with the skinned vertices following.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { cacheScene, dropGlb } from '../../src/assets/library.ts';
import { dataFile } from '../../src/data/index.ts';
import { BONES, humanBone, Rig, type BoneName } from '../../src/render/Rig.ts';
import { Stance } from '../../src/game/types.ts';

async function withSkinned<T>(fn: (rig: Rig, scene: THREE.Object3D) => T) {
  const buf = readFileSync('tools/tests/fixtures/skinned_humanoid.glb');
  const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, '');
  const op = dataFile<{ model: { glb?: string } }>('operators/sledge.json');
  const was = op.model.glb;
  op.model.glb = 'test/skinned_humanoid.glb';
  cacheScene('operator_sledge', gltf.scene);
  try {
    return fn(new Rig('sledge', 'l85a2'), gltf.scene);
  } finally {
    if (was === undefined) delete op.model.glb; else op.model.glb = was;
    dropGlb('operator_sledge');
  }
}

/** the driven model's bones by rig name */
function modelBones(rig: Rig) {
  const out = new Map<BoneName, THREE.Bone>();
  rig.root.traverse((o) => { const b = o as THREE.Bone; if (b.isBone) { const n = humanBone(b.name); if (n) out.set(n, b); } });
  return out;
}

test('bone names: Blender / Mixamo / Unreal conventions map onto the rig', () => {
  const cases: [string, BoneName | null][] = [
    ['pelvis', 'hips'], ['Hips', 'hips'], ['spine', 'spine'], ['spine.001', 'spine'], ['spine.002', 'chest'], ['Chest', 'chest'], ['neck', 'head'],
    ['upper_arm.L', 'armL'], ['UpperArm_R', 'armR'], ['mixamorig:LeftArm', 'armL'], ['forearm.R', 'foreR'], ['mixamorig:RightForeArm', 'foreR'], ['hand.L', 'handL'],
    ['thigh.L', 'thighL'], ['mixamorig:LeftUpLeg', 'thighL'], ['shin.R', 'legR'], ['calf_l', 'legL'], ['mixamorig:RightLeg', 'legR'], ['root', null],
  ];
  for (const [raw, want] of cases) assert.equal(humanBone(raw), want, raw);
});

test('a skinned operator: every bone matched, the skeleton measured from the model', async () => {
  await withSkinned((rig) => {
    assert.equal(rig.skinBones().length, BONES.length, rig.skinBones().join(', '));
    const sk = rig.skeleton();
    assert.ok(Math.abs(sk.hips[1] - 0.95) < 1e-3, `hips ${sk.hips}`);
    assert.ok(Math.abs(sk.armUpper - 0.3) < 1e-3 && Math.abs(sk.armFore - 0.24) < 1e-3, `arm ${sk.armUpper} ${sk.armFore}`);
    assert.ok(Math.abs(sk.thigh - 0.45) < 1e-3 && Math.abs(sk.shin - 0.48) < 1e-3, `leg ${sk.thigh} ${sk.shin}`);
    assert.ok(sk.shoulderL[0] < 0 && sk.thighL[0] < 0, 'left is −X');
  });
});

for (const [name, stance, speed] of [['standing', Stance.Stand, 0], ['walking', Stance.Stand, 3], ['crouched', Stance.Crouch, 0], ['prone', Stance.Prone, 0]] as const) {
  test(`a skinned operator ${name}: the model's joints sit on the rig's, its skin follows`, async () => {
    await withSkinned((rig) => {
      for (let i = 0; i < 40; i++) rig.pose(1 / 30, stance, 0.1, 0, speed, false, {});
      rig.root.updateMatrixWorld(true);
      const bones = modelBones(rig);
      for (const b of BONES) {
        const want = rig.bone(b).getWorldPosition(new THREE.Vector3());
        const got = bones.get(b)!.getWorldPosition(new THREE.Vector3());
        assert.ok(got.distanceTo(want) < 0.01, `${b}: model ${got.toArray().map((v) => v.toFixed(3))} vs rig ${want.toArray().map((v) => v.toFixed(3))}`);
      }
      // each limb's model bone points where the rig's segment goes (the T-pose arms are brought down to the rig's)
      for (const [a, c] of [['armL', 'foreL'], ['armR', 'foreR'], ['thighL', 'legL'], ['thighR', 'legR']] as [BoneName, BoneName][]) {
        const seg = rig.bone(c).getWorldPosition(new THREE.Vector3()).sub(rig.bone(a).getWorldPosition(new THREE.Vector3())).normalize();
        const bone = bones.get(a)!;
        const dir = new THREE.Vector3(0, 1, 0).applyQuaternion(bone.getWorldQuaternion(new THREE.Quaternion())); // Blender bones point along +Y
        assert.ok(dir.dot(seg) > 0.99, `${a}: bone axis ${dir.toArray().map((v) => v.toFixed(2))} vs segment ${seg.toArray().map((v) => v.toFixed(2))}`);
      }
      // the skinned hand box ends up around the rig's hand
      let mesh: THREE.SkinnedMesh | null = null;
      rig.root.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh; });
      const m = mesh! as THREE.SkinnedMesh;
      m.skeleton.update();
      const hand = rig.handWorld('right');
      let best = Infinity;
      const v = new THREE.Vector3();
      for (let i = 0; i < m.geometry.getAttribute('position').count; i++) best = Math.min(best, m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld).distanceTo(hand));
      assert.ok(best < 0.08, `nearest skinned vertex to the right hand ${best.toFixed(3)} m`);
      if (stance === Stance.Crouch) {
        const hip = rig.bone('thighL').getWorldPosition(new THREE.Vector3()), knee = rig.bone('legL').getWorldPosition(new THREE.Vector3());
        assert.ok(hip.y - knee.y < 0.4, `crouched: the thigh is no longer vertical (${(hip.y - knee.y).toFixed(2)} m drop)`);
        assert.ok(knee.z < hip.z, 'the knee comes forward');
      }
    });
  });
}
