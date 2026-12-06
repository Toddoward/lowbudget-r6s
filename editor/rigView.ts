import * as THREE from 'three';
import type { Ctx, EditorView } from './main.ts';
import { files, uploadModel } from './store.ts';
import { loadGlb } from '../src/assets/library.ts';
import { OPERATORS } from '../src/game/operators.ts';
import { BONES, Rig, type BoneName, type Skeleton } from '../src/render/Rig.ts';
import { Stance } from '../src/game/types.ts';

type V3 = [number, number, number];
const COLOR: Record<string, string> = { hips: '#f0e060', spine: '#f0c040', chest: '#f0a040', head: '#5fe08a', arm: '#5ad0f0', fore: '#e070e0', hand: '#ff8080', thigh: '#f0a050', leg: '#c08040' };
const LABEL: Record<BoneName, string> = {
  hips: 'hips 골반', spine: 'spine 허리', chest: 'chest 가슴', head: 'head 목', armL: 'armL 왼어깨', armR: 'armR 오른어깨', foreL: 'foreL 왼팔꿈치', foreR: 'foreR 오른팔꿈치',
  handL: 'handL 왼손목', handR: 'handR 오른손목', thighL: 'thighL 왼고관절', thighR: 'thighR 오른고관절', legL: 'legL 왼무릎', legR: 'legR 오른무릎',
};
/** the joint's pivot in skeleton.json, relative to its parent's (a vector), or a segment length set by dragging along it */
const OFFSET: Partial<Record<BoneName, [keyof Skeleton, BoneName | null]>> = {
  hips: ['hips', null], spine: ['spine', 'hips'], chest: ['chest', 'spine'], head: ['head', 'chest'], armL: ['shoulderL', 'chest'], armR: ['shoulderR', 'chest'], thighL: ['thighL', 'hips'], thighR: ['thighR', 'hips'],
};
const LENGTH: Partial<Record<BoneName, [keyof Skeleton, BoneName]>> = { foreL: ['armUpper', 'armL'], foreR: ['armUpper', 'armR'], handL: ['armFore', 'foreL'], handR: ['armFore', 'foreR'], legL: ['thigh', 'thighL'], legR: ['thigh', 'thighR'] };
const colorOf = (b: BoneName) => COLOR[b.replace(/[LR]$/, '')];
const round = (n: number) => Math.round(n * 1e4) / 1e4;

/**
 * Operators, the skeleton and the 3P animation: an operator's rig (procedural or its hand-made GLB) posed live — stance,
 * aim pitch, lean, walk, ADS, sprint, reload, death — with the weapon in hand. Opened on the skeleton, the joints show and
 * can be dragged (the rig is rebuilt); the animation file's values apply as you type.
 */
export class RigView implements EditorView {
  private path = '';
  private op = 'sledge';
  private rig: Rig | null = null;
  private pose = { stance: Stance.Stand as Stance, pitch: 0, lean: 0, speed: 0, ads: 0, sprint: false, reload: -1, reloadLoop: false, dead: false, rest: false };
  private t = 0;

  constructor(private ctx: Ctx) {}

  open(path: string) {
    this.path = path;
    if (path.startsWith('operators/')) this.op = path.slice(10, -5);
    this.pose.rest = path === 'rig/skeleton.json';
    this.toolbar();
    this.build();
  }
  close() { this.ctx.view3d.clear(); this.rig?.dispose(); this.rig = null; }

  private toolbar() {
    const tb = this.ctx.toolbar;
    tb.innerHTML = '';
    const p = this.pose;
    const add = (el: HTMLElement) => tb.append(el);
    if (!this.path.startsWith('operators/')) {
      const l = document.createElement('label');
      const sel = document.createElement('select');
      for (const o of Object.values(OPERATORS)) { const x = document.createElement('option'); x.value = o.id; x.textContent = o.name; sel.append(x); }
      sel.value = this.op;
      sel.onchange = () => { this.op = sel.value; this.build(); };
      l.append('오퍼레이터: ', sel);
      add(l);
    }
    const stances: [Stance, string][] = [[Stance.Stand, '서기'], [Stance.Crouch, '앉기'], [Stance.Prone, '엎드리기'], [Stance.Rappel, '레펠']];
    for (const [st, name] of stances) {
      const b = document.createElement('button');
      b.textContent = name;
      b.className = p.stance === st && !p.dead ? 'on' : '';
      b.onclick = () => { p.stance = st; p.dead = false; this.rig?.setDead(false); this.toolbar(); };
      add(b);
    }
    const slider = (name: string, key: 'pitch' | 'lean' | 'speed' | 'ads', min: number, max: number) => {
      const l = document.createElement('label');
      const r = document.createElement('input');
      r.type = 'range'; r.min = String(min); r.max = String(max); r.step = '0.01'; r.value = String(p[key]);
      r.oninput = () => { p[key] = Number(r.value); };
      l.append(name, r);
      add(l);
    };
    slider('상하', 'pitch', -1.2, 1.2);
    slider('기울기', 'lean', -1, 1);
    slider('걷기 m/s', 'speed', 0, 6);
    slider('조준', 'ads', 0, 1);
    const toggle = (name: string, get: () => boolean, set: (v: boolean) => void) => {
      const b = document.createElement('button');
      b.textContent = name;
      b.className = get() ? 'on' : '';
      b.onclick = () => { set(!get()); this.toolbar(); };
      add(b);
    };
    toggle('달리기', () => p.sprint, (v) => { p.sprint = v; });
    toggle('재장전 반복', () => p.reloadLoop, (v) => { p.reloadLoop = v; if (!v) p.reload = -1; });
    toggle('사망', () => p.dead, (v) => { p.dead = v; this.rig?.setDead(v, false, 0.3); });
  }

  private build() {
    const v = this.ctx.view3d;
    v.clear();
    this.rig?.dispose();
    const def = OPERATORS[this.op];
    this.rig = new Rig(this.op, def.shield ? def.secondary : def.primary);
    v.root.add(this.rig.root);
    v.orbit.target.set(0, 0.95, 0);
    if (v.camera.position.length() < 2.5) v.camera.position.set(2.2, 1.6, -2.4);
    const sk = files['rig/skeleton.json'] as unknown as Skeleton;
    const rig = this.rig;
    const at = (b: BoneName) => rig.bone(b).getWorldPosition(new THREE.Vector3());
    const skinned = rig.skinBones().length > 0;
    if (this.pose.rest) {
      // the skeleton: every joint at its pivot; dragging moves the pivot (relative to its parent) or sets a segment length
      rig.rest();
      for (const b of BONES) v.addHandle({ id: b, at: at(b), color: colorOf(b), label: LABEL[b], size: 0.022, onMove: skinned ? undefined : (pt) => this.moveJoint(b, pt, sk) });
    }
    v.beforeRender = (dt) => {
      const p = this.pose;
      this.t += dt;
      if (p.reloadLoop) p.reload = (this.t % 2.4) / 2.4;
      if (p.rest) {
        rig.rest();
        for (const b of BONES) if (!(v.gizmo.dragging && v.selected === b)) v.moveHandle(b, at(b));
      } else rig.pose(dt, p.stance, p.pitch, p.lean, p.speed, false, { ads: p.ads, sprint: p.sprint, reload: p.reload });
    };
    this.ctx.hint.textContent = this.pose.rest
      ? skinned
        ? `골격: ${def.name}의 GLB는 아마추어(스키닝)라 골격을 모델의 뼈에서 잽니다 — 관절은 Blender에서 옮기세요. 매칭된 뼈: ${rig.skinBones().join(', ')}`
        : '골격(휴머노이드, 골반 기준 계층): 관절(점)을 클릭해 화살표로 옮기면 data/rig/skeleton.json이 바뀝니다 — 허리·가슴·목·어깨·고관절은 부모 관절 기준 오프셋, 팔꿈치·손목·무릎은 위아래로 끌면 위팔·아래팔·허벅지 길이(좌우 공통). 정강이·손 길이는 오른쪽 폼에서.'
      : this.path === 'rig/animation.json'
        ? '애니메이션: 오른쪽 값을 바꾸면 바로 반영됩니다 (m, rad). 위 버튼·슬라이더로 자세를 바꿔 보세요.'
        : `${def.name}: 위 버튼·슬라이더로 자세를 확인하세요. 모델은 오른쪽에서 GLB로 바꿀 수 있습니다.`;
  }

  private moveJoint(b: BoneName, pt: THREE.Vector3, sk: Skeleton) {
    const rig = this.rig!;
    const off = OFFSET[b];
    if (off) {
      const [key, parent] = off;
      const base = parent ? rig.bone(parent).getWorldPosition(new THREE.Vector3()) : new THREE.Vector3();
      (sk[key] as V3) = pt.clone().sub(base).toArray().map(round) as V3;
    }
    const len = LENGTH[b];
    if (len) (sk[len[0]] as number) = round(Math.max(0.05, rig.bone(len[1]).getWorldPosition(new THREE.Vector3()).y - pt.y));
    Object.assign(rig.skeleton(), structuredClone(sk)); // the rig follows while dragging (rebuilt on the next edit)
    this.ctx.changed('rig/skeleton.json');
  }

  refresh() {
    // skeleton / operator changes need a new rig; animation values are read every frame
    if (this.path !== 'rig/animation.json' && !this.ctx.view3d.gizmo.dragging) this.build();
  }

  panel(): HTMLElement | null {
    if (!this.path.startsWith('operators/')) return null;
    const box = document.createElement('div');
    const f = files[this.path] as { model: { glb?: string } };
    const help = document.createElement('div');
    help.className = 'help';
    help.textContent = `모델: ${f.model.glb ? `public/assets/models/${f.model.glb}` : '절차적 모델 (GLB 없음)'}
오퍼레이터 GLB 규칙 (휴머노이드, 골반 기준 계층 hips → spine → chest → head / armL·R → foreL·R → handL·R / thighL·R → legL·R): 발이 원점, −Z(Blender +Y)를 보고 트랜스폼 적용, +Y Up, Draco 끔, 버텍스 컬러. 둘 중 하나로:
① 스키닝(권장): 메시 하나 + 아마추어. 뼈 이름은 위 14개 또는 흔한 이름(pelvis, spine/spine.001·spine.002, neck, upper_arm.L, forearm.L, hand.L, thigh.L, shin.L/calf_l, mixamorig:LeftArm …)이면 자동 매칭되고, 골격은 모델의 뼈에서 잽니다. T·A 포즈도 됩니다. Blender: Ctrl+P › With Automatic Weights 또는 버텍스 그룹을 뼈 이름으로. 내보내기에서 Skinning 켜기.
② 오브젝트 분리: 팔을 아래로 곧게 내린 자세로 통째로 모델링하고 부위별로 나눠 위 14개 이름으로 (접두사 sledge_ · .001 무시). 각 부위는 data/rig/skeleton.json의 관절에 붙습니다 — '리그 › skeleton'에서 관절을 모델에 맞추세요.`;
    const drop = document.createElement('div');
    drop.className = 'drop';
    drop.textContent = '여기에 .glb를 끌어다 놓거나 클릭해서 이 오퍼레이터의 모델로 가져오기';
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.glb';
    input.style.display = 'none';
    const take = async (file: File) => {
      try {
        drop.textContent = '올리는 중…';
        const glb = await uploadModel(`operator_${this.op}.glb`, await file.arrayBuffer());
        f.model.glb = glb;
        await loadGlb(`operator_${this.op}`, `/assets/models/${glb}?v=${Date.now()}`);
        this.ctx.changed(this.path);
        this.ctx.inspect();
      } catch (e) { drop.textContent = `실패: ${(e as Error).message}`; }
    };
    drop.onclick = () => input.click();
    input.onchange = () => input.files?.[0] && take(input.files[0]);
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); const file = e.dataTransfer?.files[0]; if (file) take(file); };
    box.append(help, drop, input);
    return box;
  }
}
