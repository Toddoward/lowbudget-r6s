import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { buildBones } from '../assets/build.ts';
import { operatorSpec } from '../assets/operatorModels.ts';
import { dataFile } from '../data/index.ts';
import { glbScene } from '../assets/library.ts';
import { OPERATORS } from '../game/operators.ts';
import { buildAsset } from '../assets/build.ts';
import { WEAPONS, weaponSpec } from '../game/weapons.ts';
import { extraGadgetSpec } from '../assets/gadgetModels.ts';
import { Stance } from '../game/types.ts';
import { shieldLocal, shieldPlace, shieldPlateOf, type ShieldPose } from '../game/Soldier.ts';

/** what the body is doing besides moving (drives the hold) */
export interface RigAction {
  /** 0..1 aiming down sights */
  ads?: number;
  sprint?: boolean;
  /** 0..1 through a reload, −1 not reloading */
  reload?: number;
}

const DOWN = new THREE.Vector3(0, -1, 0);
const UP = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);
type V3 = [number, number, number];
export type BoneName = 'hips' | 'spine' | 'chest' | 'head' | 'armL' | 'armR' | 'foreL' | 'foreR' | 'handL' | 'handR' | 'thighL' | 'thighR' | 'legL' | 'legR';
export const BONES: BoneName[] = ['hips', 'spine', 'chest', 'head', 'armL', 'armR', 'foreL', 'foreR', 'handL', 'handR', 'thighL', 'thighR', 'legL', 'legR'];
/** data/rig/skeleton.json: the humanoid's pivots (pelvis-rooted, feet origin, facing −Z, arms down) and segment lengths */
export interface Skeleton { hips: V3; spine: V3; chest: V3; head: V3; shoulderL: V3; shoulderR: V3; armUpper: number; armFore: number; hand: number; thighL: V3; thighR: V3; thigh: number; shin: number }
const SKD = dataFile<Skeleton>('rig/skeleton.json');
/** data/rig/animation.json: stance poses, gait, holds, sprint / rappel / reload / death (metres, radians) */
interface RigAnimation {
  blend: { stance: number; ads: number; sprint: number };
  walk: { rate: number; proneRate: number; stride: number; lift: number; proneSwing: number; fullSwingSpeed: number };
  crouch: { hipsY: number; footForward: number; footBack: number; torsoLean: number };
  prone: { hipsY: number; hipsZ: number; hipsPitch: number; torsoRoll: number; headPitch: number; headFollow: number };
  stand: { torsoRoll: number; headFollow: number; spineShare: number };
  sprint: { torsoLean: number; gunPitch: number; gunYaw: number; grip: V3 };
  rappel: { thigh: number; knee: number; legSwing: number; torsoPitch: number };
  hold: Record<'eye' | 'pocket' | 'rifle' | 'pistol' | 'pistolShielded' | 'shieldExtended' | 'leftOnFore' | 'leftOnPistol' | 'leftOnShield' | 'emptyLeft' | 'emptyRight' | 'cuffedLeft' | 'cuffedRight' | 'elbowPoleLeft' | 'elbowPoleRight' | 'kneePole', V3> & { adsEyeRelief: { rifle: number; pistol: number }; foreReach: number };
  reload: { well: V3; pistolWell: V3 };
  death: { fall: number; relax: number; hipsY: number; hipsPitch: number; sideRoll: number; thighL: V3; thighR: V3; thighRSide: number; kneeL: number; kneeR: number; torsoSide: number; head: V3; armL: V3; armR: V3; foreL: V3; foreR: V3; dropAt: number };
}
const A = dataFile<RigAnimation>('rig/animation.json');
const v3 = (v: V3) => new THREE.Vector3(...v);

/** kept for callers that re-read the skeleton after an edit (the editor): rigs read it when they are built */
export function reloadSkeleton() { /* each Rig copies the skeleton when built */ }

/** every bone's pivot in the rest pose (feet origin, arms straight down), from a skeleton */
export function restPivots(sk: Skeleton = SKD): Record<BoneName, THREE.Vector3> {
  const hips = v3(sk.hips);
  const spine = hips.clone().add(v3(sk.spine));
  const chest = spine.clone().add(v3(sk.chest));
  const armL = chest.clone().add(v3(sk.shoulderL)), armR = chest.clone().add(v3(sk.shoulderR));
  const foreL = armL.clone().setY(armL.y - sk.armUpper), foreR = armR.clone().setY(armR.y - sk.armUpper);
  const thighL = hips.clone().add(v3(sk.thighL)), thighR = hips.clone().add(v3(sk.thighR));
  return {
    hips, spine, chest, head: chest.clone().add(v3(sk.head)), armL, armR, foreL, foreR,
    handL: foreL.clone().setY(foreL.y - sk.armFore), handR: foreR.clone().setY(foreR.y - sk.armFore),
    thighL, thighR, legL: thighL.clone().setY(thighL.y - sk.thigh), legR: thighR.clone().setY(thighR.y - sk.thigh),
  };
}

/**
 * A model bone's name → the rig's bone (`pelvis` → hips, `upper_arm.L` / `UpperArm_L` / `mixamorig:LeftArm` → armL,
 * `forearm.R` → foreR, `calf_l` / `shin.L` → legL, `spine` / `spine1` / `spine.001` → spine, `spine2` / `spine.002` /
 * `chest` → chest …), or null.
 */
export function humanBone(raw: string): BoneName | null {
  let n = raw.replace(/^.*[:|]/, '');
  if (!/^spine\.\d{3}$/i.test(n)) n = n.replace(/\.\d{3}$/, ''); // a Blender duplicate (.001) — but spine.001 / spine.002 are the spine's segments
  let side: 'L' | 'R' | '' = '';
  const sm = n.match(/^(left|right)[_. ]?/i) ?? n.match(/[_. ]?(left|right)$/i);
  if (sm) { side = sm[1].toLowerCase() === 'left' ? 'L' : 'R'; n = n.replace(sm[0], ''); }
  const s2 = n.match(/[_. ](l|r)$/i) ?? n.match(/^(l|r)[_. ]/i) ?? n.match(/[a-z](L|R)$/);
  if (!side && s2) { side = s2[1].toUpperCase() as 'L' | 'R'; n = n.replace(s2[0], s2[0].length > 1 && /[a-z]/.test(s2[0][0]) ? s2[0][0] : ''); }
  const k = n.toLowerCase().replace(/[_. ]/g, '');
  const table: [RegExp, string][] = [
    [/^(hips|pelvis)$/, 'hips'], [/^(spine|spine0*1|lowerspine|abdomen)$/, 'spine'], [/^(chest|spine0*[23]|upperchest|thorax)$/, 'chest'],
    [/^(head|neck)$/, 'head'], [/^(arm|upperarm|uparm|shoulder)$/, 'arm'], [/^(fore|forearm|lowerarm|elbow)$/, 'fore'], [/^(hand|wrist)$/, 'hand'],
    [/^(thigh|upperleg|upleg)$/, 'thigh'], [/^(leg|shin|calf|lowerleg|knee)$/, 'leg'],
  ];
  for (const [re, b] of table) if (re.test(k)) {
    if (['hips', 'spine', 'chest', 'head'].includes(b)) return side ? null : (b as BoneName);
    return side ? (`${b}${side}` as BoneName) : null;
  }
  return null;
}

/** an operator model with an armature: its bones follow the rig's (rest pose matched by direction, any rest pose) */
interface Skin { model: THREE.Object3D; bones: { bone: THREE.Bone; name: BoneName; q: THREE.Quaternion }[]; hips: THREE.Bone | null }

/**
 * Third-person operator rig: a humanoid, pelvis-rooted (data/rig/skeleton.json) — hips → spine → chest → head,
 * chest → armL/R → foreL/R → handL/R, hips → thighL/R → legL/R; each bone a pivot group (facing −Z).
 * Poses: stand / crouch / prone / rappel (upright against the wall) / rappel-inverted (flipped, head down) + lean roll
 * + aim pitch + gait; the legs reach their feet with two-bone IK (knees forward), the hands what is held (right on the
 * grip, left on the handguard / cupping the pistol / on the shield handle — the same holds as first person). The gun and
 * the shield hang off the root (body frame) so the shield is exactly where its collider is (Soldier.shieldPlace).
 * The body is the procedural model, an operator's hand-made model split into one object per bone (modelled whole, in the
 * rest pose), or a skinned model whose armature is driven bone by bone.
 */
export class Rig {
  readonly root = new THREE.Group();
  private readonly g = Object.fromEntries(BONES.map((b) => [b, new THREE.Group()])) as Record<BoneName, THREE.Group>;
  private readonly sk: Skeleton;
  private skin: Skin | null = null;
  private gun: THREE.Group | null = null;
  private gunAnchors: Record<string, [number, number, number]> = {};
  private pistol = false;
  weaponId: string | null = null;
  private shield: THREE.Group | null = null;
  private shieldPose: ShieldPose | null = null;
  private readonly plate;
  private readonly cuffed: boolean;
  private walk = 0;
  private stanceBlend = 0;
  private adsK = 0;
  private sprintK = 0;
  dead = false;
  private deathT = 0;
  private fallFwd = false;
  private fallSide = 0;
  readonly nameTag: THREE.Sprite | null = null;
  /** root-space hand targets of the last pose (tests / debugging) */
  readonly targets = { left: new THREE.Vector3(), right: new THREE.Vector3() };

  constructor(operatorId: string, weaponId: string | null, label?: string, labelColor = '#ffffff') {
    const def = OPERATORS[operatorId] ?? OPERATORS.recruit;
    this.sk = structuredClone(SKD);
    const g = this.g;
    // a hand-made model (data: model.glb): skinned (an armature) or one object per bone, modelled whole in the rest pose
    const linked = dataFile<{ model?: { glb?: string } }>(`operators/${def.id}.json`).model?.glb ? glbScene(`operator_${def.id}`) : null;
    let skinned = false;
    linked?.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned = true; });
    if (linked && skinned) this.skin = this.setupSkin(linked);
    this.build();
    if (!this.skin) {
      const bones = buildBones(operatorSpec(def));
      const rest = restPivots(this.sk);
      for (const b of BONES) {
        const m = bones.get(b);
        if (!m) continue;
        if (linked) m.position.copy(rest[b]).negate();
        g[b].add(m);
      }
    }
    this.cuffed = def.team === 'hostage';
    this.plate = shieldPlateOf(def);
    if (weaponId) this.setWeapon(weaponId);
    if (def.shield) {
      this.shield = buildAsset(extraGadgetSpec(def.gadget === 'flash_shield' ? 'flash_shield' : 'shield')!);
      this.root.add(this.shield);
      this.shieldPose = 'front';
    }
    if (label) {
      const sprite = makeLabel(label, labelColor);
      sprite.position.set(0, 2.15, 0);
      this.root.add(sprite);
      (this as { nameTag: THREE.Sprite | null }).nameTag = sprite;
    }
    this.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; } });
  }

  /** the pivot groups from the skeleton */
  private build() {
    const { g, sk } = this;
    this.root.add(g.hips);
    g.hips.position.set(...sk.hips);
    g.hips.add(g.spine, g.thighL, g.thighR);
    g.spine.position.set(...sk.spine);
    g.spine.add(g.chest);
    g.chest.position.set(...sk.chest);
    g.chest.add(g.head, g.armL, g.armR);
    g.head.position.set(...sk.head);
    g.armL.position.set(...sk.shoulderL);
    g.armR.position.set(...sk.shoulderR);
    for (const s of ['L', 'R'] as const) {
      g[`arm${s}`].add(g[`fore${s}`]);
      g[`fore${s}`].position.set(0, -sk.armUpper, 0);
      g[`fore${s}`].add(g[`hand${s}`]);
      g[`hand${s}`].position.set(0, -sk.armFore, 0);
      g[`thigh${s}`].position.set(...sk[`thigh${s}`]);
      g[`thigh${s}`].add(g[`leg${s}`]);
      g[`leg${s}`].position.set(0, -sk.thigh, 0);
    }
  }

  /**
   * A skinned model: its bones are matched by name (humanBone), the skeleton is measured from them (so the model's
   * proportions win), and each bone remembers how its rest orientation relates to the rig's rest pose (the rig rests
   * standing with arms down; a T- or A-pose model works too).
   */
  private setupSkin(src: THREE.Object3D): Skin {
    const model = cloneSkinned(src);
    model.updateMatrixWorld(true);
    const found = new Map<BoneName, THREE.Bone>();
    model.traverse((o) => { const b = o as THREE.Bone; if (b.isBone) { const n = humanBone(b.name); if (n && !found.has(n)) found.set(n, b); } });
    const at = (n: BoneName) => found.get(n)?.getWorldPosition(new THREE.Vector3());
    const sk = this.sk;
    const rel = (a: BoneName, b: BoneName): V3 | null => { const p = at(a), q = at(b); return p && q ? (p.sub(q).toArray() as V3) : null; };
    const len = (a: BoneName, b: BoneName) => { const p = at(a), q = at(b); return p && q ? p.distanceTo(q) : null; };
    const hp = at('hips');
    if (hp) sk.hips = hp.toArray() as V3;
    sk.spine = rel('spine', 'hips') ?? sk.spine;
    sk.chest = rel('chest', 'spine') ?? sk.chest;
    sk.head = rel('head', 'chest') ?? sk.head;
    sk.shoulderL = rel('armL', 'chest') ?? sk.shoulderL;
    sk.shoulderR = rel('armR', 'chest') ?? sk.shoulderR;
    sk.armUpper = len('foreL', 'armL') ?? sk.armUpper;
    sk.armFore = len('handL', 'foreL') ?? sk.armFore;
    sk.thighL = rel('thighL', 'hips') ?? sk.thighL;
    sk.thighR = rel('thighR', 'hips') ?? sk.thighR;
    sk.thigh = len('legL', 'thighL') ?? sk.thigh;
    const knee = at('legL');
    if (knee) sk.shin = knee.y;
    // each bone's rest direction (to its child bone, else its own +Y — Blender bones point along +Y) → the rig's
    const child: Partial<Record<BoneName, BoneName>> = { hips: 'spine', spine: 'chest', chest: 'head', armL: 'foreL', armR: 'foreR', foreL: 'handL', foreR: 'handR', thighL: 'legL', thighR: 'legR' };
    const bones: Skin['bones'] = [];
    model.traverse((o) => {
      const b = o as THREE.Bone;
      if (!b.isBone) return;
      const name = [...found].find(([, x]) => x === b)?.[0];
      if (!name) return;
      const R = b.getWorldQuaternion(new THREE.Quaternion());
      const c = child[name] ? at(child[name]!) : undefined;
      const dir = c ? c.sub(b.getWorldPosition(new THREE.Vector3())).normalize() : UP.clone().applyQuaternion(R);
      const want = ['hips', 'spine', 'chest', 'head'].includes(name) ? UP : DOWN;
      const C = new THREE.Quaternion().setFromUnitVectors(dir, want);
      bones.push({ bone: b, name, q: C.multiply(R) });
    });
    this.root.add(model);
    return { model, bones, hips: found.get('hips') ?? null };
  }

  /** drive the skinned model's bones from the rig's groups (world rotation = group's × the bone's rest relation) */
  private driveSkin() {
    const s = this.skin;
    if (!s) return;
    this.root.updateMatrixWorld(true);
    if (s.hips) {
      const p = this.g.hips.getWorldPosition(new THREE.Vector3());
      s.hips.parent!.updateWorldMatrix(true, false);
      s.hips.position.copy(s.hips.parent!.worldToLocal(p));
    }
    const pq = new THREE.Quaternion();
    for (const { bone, name, q } of s.bones) {
      bone.parent!.updateWorldMatrix(true, false);
      bone.parent!.getWorldQuaternion(pq);
      const w = this.g[name].getWorldQuaternion(new THREE.Quaternion()).multiply(q);
      bone.quaternion.copy(pq.invert().multiply(w));
      bone.updateMatrixWorld(true);
    }
  }

  setWeapon(id: string | null) {
    if (this.gun) this.root.remove(this.gun);
    this.gun = null;
    this.weaponId = id;
    if (!id) return;
    const spec = weaponSpec(id);
    this.gun = buildAsset(spec);
    this.gunAnchors = spec.anchors ?? {};
    this.pistol = WEAPONS[id]?.cls === 'Pistol';
    this.gun.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
    this.root.add(this.gun);
  }

  /** front (viewport on the eye line) · run (carried at the left side) · ads (swung aside) · back · ext (Montagne) */
  setShieldPose(pose: ShieldPose | null) {
    if (this.shield && pose) this.shieldPose = pose;
  }

  /**
   * @param pitch aim pitch (rad, + up)  @param lean -1..1 (+ right)  @param speed horizontal m/s
   */
  pose(dt: number, stance: Stance, pitch: number, lean: number, speed: number, inverted = false, act: RigAction = {}) {
    if (this.dead) {
      this.deathPose(dt);
      this.driveSkin();
      return;
    }
    const { g, sk } = this;
    const prone = stance === Stance.Prone;
    const crouch = stance === Stance.Crouch;
    const rappel = stance === Stance.Rappel;
    const target = prone ? 2 : crouch ? 1 : 0;
    this.stanceBlend += (target - this.stanceBlend) * Math.min(1, dt * A.blend.stance);
    const sb = this.stanceBlend;
    this.walk += dt * speed * (prone ? A.walk.proneRate : A.walk.rate);
    const gait = Math.min(1, speed / A.walk.fullSwingSpeed);
    this.adsK += ((act.ads ?? 0) - this.adsK) * Math.min(1, dt * A.blend.ads);
    this.sprintK += ((act.sprint ? 1 : 0) - this.sprintK) * Math.min(1, dt * A.blend.sprint);

    this.root.rotation.z = inverted ? Math.PI : 0;
    // hips and the torso bend (pitch forward / roll), shared between spine and chest
    let bend = 0, roll = 0;
    if (rappel) {
      g.hips.position.set(...sk.hips);
      g.hips.rotation.set(0, 0, 0);
      bend = A.rappel.torsoPitch;
    } else if (sb > 1) {
      // crouch → prone: the body tips forward onto the floor
      const k = sb - 1;
      g.hips.position.set(sk.hips[0], THREE.MathUtils.lerp(A.crouch.hipsY, A.prone.hipsY, k), THREE.MathUtils.lerp(0, A.prone.hipsZ, k));
      g.hips.rotation.set(THREE.MathUtils.lerp(0, A.prone.hipsPitch, k), 0, 0);
      bend = -A.crouch.torsoLean * (1 - k);
      roll = lean * A.prone.torsoRoll;
    } else {
      // standing → crouched: the hips drop (the knees bend to keep the feet on the floor); crouched / sprinting the
      // upper body leans forward (−X tips +Y toward −Z)
      g.hips.position.set(sk.hips[0], THREE.MathUtils.lerp(sk.hips[1], A.crouch.hipsY, sb), sk.hips[2]);
      g.hips.rotation.set(0, 0, 0);
      bend = -(sb * A.crouch.torsoLean + this.sprintK * A.sprint.torsoLean);
      roll = -lean * A.stand.torsoRoll;
    }
    const share = A.stand.spineShare;
    g.spine.rotation.set(bend * share, 0, roll * share);
    g.chest.rotation.set(bend * (1 - share), 0, roll * (1 - share));
    g.head.rotation.set(THREE.MathUtils.clamp(prone ? pitch * A.prone.headFollow + A.prone.headPitch : pitch * A.stand.headFollow - bend, -1, 1.6), 0, 0);
    for (const b of ['hips', 'spine', 'chest', 'head'] as const) g[b].updateMatrix();
    this.root.updateMatrix();
    this.legs(sb, gait, rappel);
    const chestM = new THREE.Matrix4().multiplyMatrices(g.hips.matrix, g.spine.matrix).multiply(g.chest.matrix);
    const toRoot = (p: THREE.Vector3) => p.clone().applyMatrix4(chestM);

    // --- the shield: exactly where its collider is
    const sp = this.shield ? this.shieldPose : null;
    if (this.shield && sp) {
      const pl = shieldPlace(sp, stance === Stance.Rappel ? Stance.Stand : stance, this.plate);
      const { p, q } = shieldLocal(pl);
      this.shield.position.copy(p);
      this.shield.quaternion.copy(q);
      this.shield.scale.set(pl.sx, pl.sy, 1);
      this.shield.visible = true;
    }

    // --- the gun, held along the aim (body frame: x right, y up, −z ahead)
    const aim = new THREE.Vector3(0, Math.sin(pitch), -Math.cos(pitch));
    const shoulderR = toRoot(v3(sk.shoulderR));
    const eye = v3(A.hold.eye).applyMatrix4(chestM.clone().multiply(g.head.matrix));
    const shielded = !!sp && sp !== 'back';
    // hold point of the grip in the aim frame, from the right shoulder (rifle at the shoulder pocket; a pistol pushed out)
    // hold of the grip in the aim frame: a rifle pivots on the shoulder pocket (just in from the shoulder joint), a pistol is pushed out
    const pocket = shoulderR.clone().add(v3(A.hold.pocket));
    const hold = v3(this.pistol ? (shielded ? A.hold.pistolShielded : A.hold.pistol) : A.hold.rifle);
    let gunQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), aim);
    const grip = new THREE.Vector3(...(this.gunAnchors.grip ?? [0, -0.03, 0]));
    const sight = new THREE.Vector3(...(this.gunAnchors.sight ?? [0, 0.08, 0.05]));
    const hipGrip = pocket.clone().add(hold.applyQuaternion(gunQ));
    // aiming: the sight on the eye line, eye relief behind it
    const adsGrip = eye.clone().addScaledVector(aim, this.pistol ? A.hold.adsEyeRelief.pistol : A.hold.adsEyeRelief.rifle).sub(sight.clone().sub(grip).applyQuaternion(gunQ));
    const ext = sp === 'ext';
    let gripAt = hipGrip.lerp(adsGrip, ext ? 0 : this.adsK);
    // sprinting: low ready, muzzle down and across the body
    if (this.sprintK > 0.01 && !shielded) {
      const low = new THREE.Quaternion().setFromEuler(new THREE.Euler(A.sprint.gunPitch, A.sprint.gunYaw, 0, 'YXZ'));
      gunQ = gunQ.slerp(low, this.sprintK);
      gripAt = gripAt.lerp(shoulderR.clone().add(v3(A.sprint.grip)), this.sprintK);
    }
    if (ext) gripAt = shoulderR.clone().add(v3(A.hold.shieldExtended)); // Montagne extended: the pistol lowered behind it
    // where the left hand goes on the gun (gun-local), if it holds the gun
    const fore = new THREE.Vector3(...(this.gunAnchors.fore ?? [0, 0.02, -0.2]));
    fore.z = Math.max(fore.z, grip.z - A.hold.foreReach); // the rear of a long handguard: a natural reach ahead of the grip
    const leftOnGun = this.gun && !shielded ? (this.pistol ? grip.clone().add(v3(A.hold.leftOnPistol)) : fore.add(v3(A.hold.leftOnFore))) : null;
    // never further than the arms reach: slide the gun back along the aim until both hands are on it
    const shoulderL = toRoot(v3(sk.shoulderL));
    const reach = sk.armUpper + sk.armFore + sk.hand - 0.01;
    for (let i = 0; i < 12; i++) {
      const left = leftOnGun ? gripAt.clone().add(leftOnGun.clone().sub(grip).applyQuaternion(gunQ)) : null;
      if (gripAt.distanceTo(shoulderR) <= reach && (!left || left.distanceTo(shoulderL) <= reach)) break;
      gripAt.addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(gunQ), -0.02);
    }
    const rightT = gripAt.clone();
    let leftT: THREE.Vector3;
    if (this.gun) {
      this.gun.quaternion.copy(gunQ);
      this.gun.position.copy(gripAt).sub(grip.clone().applyQuaternion(gunQ));
      this.gun.visible = true;
    }
    if (shielded && this.shield) {
      // the left hand on the shield's handle (plate-local (0, −0.02, 0.035))
      this.shield.updateMatrix();
      leftT = v3(A.hold.leftOnShield).applyMatrix4(this.shield.matrix);
    } else if (this.gun && leftOnGun) {
      // the left hand under the handguard / cupping the pistol grip
      leftT = this.gun.position.clone().add(leftOnGun.clone().applyQuaternion(gunQ));
    } else if (this.cuffed) {
      leftT = toRoot(v3(A.hold.cuffedLeft));
    } else {
      // nothing in hand: hands low in front
      leftT = toRoot(v3(A.hold.emptyLeft));
    }
    let rightHand = rightT;
    if (!this.gun) rightHand = toRoot(v3(this.cuffed ? A.hold.cuffedRight : A.hold.emptyRight));
    // reloading: the left hand goes to the magazine well and back
    const rk = act.reload ?? -1;
    if (rk >= 0 && this.gun && !shielded) {
      const well = this.gun.position.clone().add(v3(this.pistol ? A.reload.pistolWell : A.reload.well).applyQuaternion(gunQ));
      leftT = leftT.lerp(well, Math.sin(Math.min(1, rk) * Math.PI));
    }
    this.targets.left.copy(leftT);
    this.targets.right.copy(rightHand);

    // --- arms: two-bone IK in chest space, elbows out and down; the hand carries on along the forearm
    const inv = chestM.clone().invert();
    solveLimb(g.armR, g.foreR, v3(sk.shoulderR), rightHand.clone().applyMatrix4(inv), v3(A.hold.elbowPoleRight), sk.armUpper, sk.armFore + sk.hand);
    solveLimb(g.armL, g.foreL, v3(sk.shoulderL), leftT.clone().applyMatrix4(inv), v3(A.hold.elbowPoleLeft), sk.armUpper, sk.armFore + sk.hand);
    g.handL.quaternion.identity();
    g.handR.quaternion.identity();
    this.driveSkin();
  }

  /**
   * The legs: each foot is put on the floor (a stride and a lift with the gait; crouched one foot forward, one back) and
   * the knee bends forward to reach it (two-bone IK); prone the legs lie along the body with a small crawl kick;
   * rappelling they are set against the wall.
   */
  private legs(sb: number, gait: number, rappel: boolean) {
    const { g, sk } = this;
    const toHips = g.hips.matrix.clone().invert();
    for (const s of ['L', 'R'] as const) {
      const thigh = g[`thigh${s}`], leg = g[`leg${s}`];
      const ph = this.walk + (s === 'L' ? 0 : Math.PI);
      if (rappel) {
        thigh.rotation.set(A.rappel.thigh + Math.sin(ph) * gait * A.rappel.legSwing, 0, 0);
        leg.rotation.set(A.rappel.knee, 0, 0);
        continue;
      }
      const hip = thigh.position.clone().applyMatrix4(g.hips.matrix);
      const c = Math.min(1, sb);
      const foot = new THREE.Vector3(hip.x, Math.max(0, Math.cos(ph)) * A.walk.lift * gait, -Math.sin(ph) * A.walk.stride * gait + c * (s === 'L' ? -A.crouch.footForward : A.crouch.footBack));
      solveLimb(thigh, leg, thigh.position, foot.applyMatrix4(toHips), v3(A.hold.kneePole), sk.thigh, sk.shin);
      if (sb > 1) {
        const k = sb - 1;
        thigh.quaternion.slerp(new THREE.Quaternion().setFromAxisAngle(X, Math.sin(ph) * gait * A.walk.proneSwing), k);
        leg.quaternion.slerp(new THREE.Quaternion(), k);
      }
    }
  }

  /** world position of a hand's centre (tests) */
  handWorld(side: 'left' | 'right', out = new THREE.Vector3()) {
    const h = side === 'left' ? this.g.handL : this.g.handR;
    this.root.updateMatrixWorld(true);
    return out.set(0, -this.sk.hand, 0).applyMatrix4(h.matrixWorld);
  }

  /** back to the rest pose (the skeleton's pivots, arms and legs straight down): the editor's skeleton view */
  rest() {
    this.root.rotation.set(0, 0, 0);
    if (this.gun) this.gun.visible = false; // the next pose puts it back in hand
    if (this.shield) this.shield.visible = false;
    for (const b of BONES) this.g[b].rotation.set(0, 0, 0);
    this.build();
    this.driveSkin();
  }

  /** a bone's pivot group (the editor: joints) */
  bone(name: BoneName): THREE.Group { return this.g[name]; }
  /** the skeleton this rig was built with (the data's, or measured from a skinned model) */
  skeleton(): Skeleton { return this.sk; }
  /** the skinned model's matched bones (the editor), empty for a procedural / split model */
  skinBones(): string[] { return this.skin?.bones.map((b) => `${b.name} ← ${b.bone.name}`) ?? []; }

  /**
   * @param fallForward face down (shot from behind, or already prone) — else onto the back
   * @param side a small sideways roll (−1..1), so bodies don't all land the same way
   */
  setDead(dead: boolean, fallForward = false, side = 0) {
    this.dead = dead;
    this.fallFwd = fallForward;
    this.fallSide = side;
    if (!dead) {
      this.deathT = 0;
      for (const b of ['hips', 'head', 'thighL', 'thighR', 'legL', 'legR'] as const) this.g[b].rotation.set(0, 0, 0);
      if (this.gun) this.gun.visible = true;
    }
    if (this.nameTag) this.nameTag.visible = !dead;
  }

  /** collapse from whatever pose the body was in (walking, crouched, rappelling) to lying flat, limbs relaxed */
  private deathPose(dt: number) {
    const was = this.deathT;
    const D = A.death;
    const g = this.g;
    this.deathT = Math.min(1, this.deathT + dt * D.fall);
    if (was >= 1) return;
    const e = 1 - (1 - this.deathT) ** 3; // the fall
    const k = Math.min(1, dt * D.relax); // limbs relax toward the lying pose
    const f = this.fallFwd ? -1 : 1;
    const ap = (o: THREE.Object3D, x: number, y: number, z: number) => {
      o.rotation.x += (x - o.rotation.x) * k;
      o.rotation.y += (y - o.rotation.y) * k;
      o.rotation.z += (z - o.rotation.z) * k;
    };
    this.root.rotation.z = 0; // a rappeller upside down falls the right way up
    // lying on the back (+π/2 about X: legs forward, torso back) or face down (−π/2), hips on the floor
    g.hips.position.y += (D.hipsY - g.hips.position.y) * e;
    g.hips.position.z += (0 - g.hips.position.z) * k;
    g.hips.rotation.x += (f * D.hipsPitch - g.hips.rotation.x) * e;
    g.hips.rotation.y += (0 - g.hips.rotation.y) * k;
    g.hips.rotation.z += (this.fallSide * D.sideRoll - g.hips.rotation.z) * e;
    // legs out, a little apart, knees loose; torso flat; head turned aside; arms flung out, elbows loose
    ap(g.thighL, ...D.thighL);
    ap(g.thighR, D.thighR[0], D.thighR[1], D.thighR[2] + this.fallSide * D.thighRSide);
    ap(g.legL, D.kneeL, 0, 0);
    ap(g.legR, D.kneeR, 0, 0);
    ap(g.spine, 0, 0, this.fallSide * D.torsoSide * 0.5);
    ap(g.chest, 0, 0, this.fallSide * D.torsoSide * 0.5);
    ap(g.head, f * D.head[0], (this.fallSide >= 0 ? 1 : -1) * D.head[1], D.head[2]);
    ap(g.armL, D.armL[0] * f, D.armL[1], D.armL[2]);
    ap(g.armR, D.armR[0] * f, D.armR[1], D.armR[2]);
    ap(g.foreL, ...D.foreL);
    ap(g.foreR, ...D.foreR);
    if (this.gun && this.deathT > D.dropAt) this.gun.visible = false; // dropped
    if (this.shield && this.deathT > D.dropAt) this.shield.visible = false;
  }

  dispose() {
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !(m as THREE.SkinnedMesh).isSkinnedMesh) m.geometry.dispose();
    });
  }
}

/**
 * Two-bone limb: the upper segment hangs from `base` (its −Y toward the joint), the lower from the joint; the joint
 * (elbow / knee) goes on the side of `pole`. Out-of-reach targets are reached for along the line.
 */
function solveLimb(upper: THREE.Object3D, lower: THREE.Object3D, base: THREE.Vector3, target: THREE.Vector3, pole: THREE.Vector3, l1: number, l2: number) {
  const d = target.clone().sub(base);
  const dist = THREE.MathUtils.clamp(d.length(), Math.abs(l1 - l2) + 0.02, l1 + l2 - 0.002);
  const dir = d.lengthSq() > 1e-8 ? d.normalize() : DOWN.clone();
  const a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const pn = pole.clone().addScaledVector(dir, -pole.dot(dir));
  if (pn.lengthSq() < 1e-6) pn.set(0, -1, 0).addScaledVector(dir, -dir.y);
  pn.normalize();
  const joint = base.clone().addScaledVector(dir, a).addScaledVector(pn, h);
  const end = base.clone().addScaledVector(dir, dist);
  upper.quaternion.setFromUnitVectors(DOWN, joint.clone().sub(base).normalize());
  const lowerDir = end.sub(joint).normalize().applyQuaternion(upper.quaternion.clone().invert());
  lower.quaternion.setFromUnitVectors(DOWN, lowerDir);
}

function makeLabel(text: string, color: string): THREE.Sprite {
  // headless (node tests / tools): no canvas, an empty sprite keeps the rig's shape
  if (typeof document === 'undefined') return new THREE.Sprite();
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.font = '600 30px "Rajdhani", "Segoe UI", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 5;
  g.strokeStyle = 'rgba(0,0,0,0.75)';
  g.strokeText(text, 128, 32);
  g.fillStyle = color;
  g.fillText(text, 128, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: true, transparent: true }));
  s.scale.set(1.1, 0.28, 1);
  s.renderOrder = 10;
  return s;
}
