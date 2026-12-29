import type { PartBox, ShellDef, ShellId, VehicleDef, VehicleId } from '../contract';

type V3 = [number, number, number];

function box(
  role: PartBox['role'],
  attach: PartBox['attach'],
  center: V3,
  size: V3,
  color: number,
): PartBox {
  return { role, attach, center, size, color };
}

function wheel(index: number, center: V3, size: V3, color: number): PartBox {
  return { role: 'wheel', attach: 'hull', center, size, color, wheel: index };
}

function deco(attach: PartBox['attach'], center: V3, size: V3, color: number): PartBox {
  return box('deco', attach, center, size, color);
}

/** The same deco box on both sides of the x = 0 plane; x is given for the right side. */
function pair(attach: PartBox['attach'], [x, y, z]: V3, size: V3, color: number): PartBox[] {
  return [deco(attach, [-x, y, z], size, color), deco(attach, [x, y, z], size, color)];
}

/** An angled member as n boxes stepped from one point to another. */
function steps(attach: PartBox['attach'], from: V3, to: V3, n: number, size: V3, color: number): PartBox[] {
  return Array.from({ length: n }, (_, i) => {
    const t = (i + 0.5) / n;
    const at = (axis: number) => from[axis] + (to[axis] - from[axis]) * t;
    return deco(attach, [at(0), at(1), at(2)], size, color);
  });
}

// The renderer treats hull deco that sits in or on a wheel box as part of that wheel, so it
// reacts with the wheel when it is hit.

/** Rim, spokes and hub on the outer face of a wooden wheel box. */
function spokes([x, y, z]: V3, [w, d]: V3, rim: number): PartBox[] {
  const out = Math.sign(x);
  const face = x + out * (w / 2 + 0.03);
  const edge = d / 2 - 0.07;
  return [
    deco('hull', [face, y + edge, z], [0.08, 0.14, d * 0.66], rim),
    deco('hull', [face, y - edge, z], [0.08, 0.14, d * 0.66], rim),
    deco('hull', [face, y, z + edge], [0.08, d * 0.66, 0.14], rim),
    deco('hull', [face, y, z - edge], [0.08, d * 0.66, 0.14], rim),
    deco('hull', [face, y, z], [0.06, d - 0.2, 0.09], rim),
    deco('hull', [face, y, z], [0.05, 0.09, d - 0.2], rim),
    deco('hull', [x + out * (w / 2 + 0.08), y, z], [0.16, 0.24, 0.24], IRON),
  ];
}

/** Road wheels, drive sprocket (rear), idler (front) and treads of one side's track box. */
function track([x, y, z]: V3, [w, h, l]: V3, roadWheels: number, wheelColor: number): PartBox[] {
  const out = Math.sign(x);
  const face = x + out * (w / 2 + 0.03);
  const hub = x + out * (w / 2 + 0.09);
  const end = l / 2 - 0.32;
  const span = l - 1.5;
  const parts: PartBox[] = [];
  for (let i = 0; i < roadWheels; i++) {
    const at = z - span / 2 + (span * i) / (roadWheels - 1);
    parts.push(deco('hull', [face, y - h * 0.1, at], [0.1, h * 0.52, (span / (roadWheels - 1)) * 0.8], wheelColor));
  }
  for (const at of [z - end, z + end]) {
    parts.push(deco('hull', [face, y + h * 0.08, at], [0.12, h * 0.55, 0.42], IRON));
    parts.push(deco('hull', [hub, y + h * 0.08, at], [0.08, h * 0.2, 0.16], TREAD));
  }
  for (const at of [-0.32, 0, 0.32]) {
    parts.push(deco('hull', [x, y + h / 2 + 0.02, z + at * l], [w + 0.08, 0.07, 0.22], TREAD));
  }
  return parts;
}

/** Road wheels and treads of one short track pod. */
function pod([x, y, z]: V3, [w, h, l]: V3): PartBox[] {
  const face = x + Math.sign(x) * (w / 2 + 0.03);
  return [
    deco('hull', [face, y - 0.1, z - l / 4], [0.1, h * 0.55, l * 0.38], 0x8793a6),
    deco('hull', [face, y - 0.1, z + l / 4], [0.1, h * 0.55, l * 0.38], 0x8793a6),
    deco('hull', [x, y + h / 2 + 0.02, z - l / 4], [w + 0.08, 0.07, 0.22], TREAD),
    deco('hull', [x, y + h / 2 + 0.02, z + l / 4], [w + 0.08, 0.07, 0.22], TREAD),
    deco('hull', [x, y, z - l / 2 - 0.02], [w + 0.06, 0.2, 0.07], TREAD),
    deco('hull', [x, y, z + l / 2 + 0.02], [w + 0.06, 0.2, 0.07], TREAD),
  ];
}

const OAK = 0x9c6b3a;
const DARK_OAK = 0x6b4423;
const PALE_OAK = 0xb98a54;
const SHADOW_OAK = 0x3f2a18;
const ROPE = 0xd9c38a;
const IRON = 0x5a5f66;
const RUBBER = 0x25272b;
const TREAD = 0x6d675c;
const LAMP = 0xffe9a0;

// Every pivot has x = 0 and z = 0; barrel boxes point along +z at pitch 0.
export const VEHICLES: Record<VehicleId, VehicleDef> = {
  ballista: {
    id: 'ballista',
    nameZh: '弩砲',
    nameEn: 'Ballista',
    descZh: '輕快的兩輪弩砲，盾兵可反彈光束。\n\n朗基努斯之槍必殺率 20%。',
    speed: 8,
    wheels: 2,
    maxHp: 10000,
    pivot: [0, 1.6, 0],
    muzzleLen: 2.2,
    radius: 1.3,
    wooden: true,
    selectable: true,
    parts: [
      // Carriage, stock and spoked wheels.
      box('body', 'hull', [0, 0.75, -0.1], [1.2, 0.4, 3.0], OAK),
      wheel(0, [-0.85, 0.6, 0], [0.3, 1.2, 1.2], SHADOW_OAK),
      wheel(1, [0.85, 0.6, 0], [0.3, 1.2, 1.2], SHADOW_OAK),
      ...spokes([-0.85, 0.6, 0], [0.3, 1.2, 1.2], PALE_OAK),
      ...spokes([0.85, 0.6, 0], [0.3, 1.2, 1.2], PALE_OAK),
      deco('hull', [0, 0.6, 0], [1.5, 0.14, 0.14], IRON),
      deco('hull', [0, 0.45, -1.65], [0.3, 0.4, 0.8], DARK_OAK),
      deco('hull', [0, 0.75, -1.25], [1.26, 0.44, 0.1], IRON),
      deco('hull', [0, 0.75, 1.1], [1.26, 0.44, 0.1], IRON),
      box('turret', 'turret', [0, 1.2, 0], [0.6, 0.5, 0.7], IRON),
      box('barrel', 'barrel', [0, 1.6, 0.6], [0.35, 0.3, 3.0], OAK),
      // Winch at the back of the stock.
      deco('barrel', [0, 1.6, -1.0], [0.7, 0.16, 0.16], DARK_OAK),
      ...pair('barrel', [0.42, 1.6, -1.0], [0.08, 0.44, 0.08], IRON),
      // Bow arms sweeping back from their rope bundles, the drawn string and the bolt.
      ...steps('barrel', [-0.25, 1.6, 1.65], [-1.45, 1.6, 1.15], 3, [0.42, 0.18, 0.22], 0xb5382e),
      ...steps('barrel', [0.25, 1.6, 1.65], [1.45, 1.6, 1.15], 3, [0.42, 0.18, 0.22], 0xb5382e),
      ...pair('barrel', [0.3, 1.6, 1.65], [0.2, 0.6, 0.24], ROPE),
      ...steps('barrel', [-1.45, 1.66, 1.15], [0, 1.78, -0.5], 4, [0.38, 0.05, 0.28], ROPE),
      ...steps('barrel', [1.45, 1.66, 1.15], [0, 1.78, -0.5], 4, [0.38, 0.05, 0.28], ROPE),
      deco('barrel', [0, 1.81, 0.9], [0.09, 0.09, 2.6], 0xe6e6e6),
      deco('barrel', [0, 1.81, 2.3], [0.2, 0.14, 0.28], IRON),
      deco('barrel', [0, 1.85, -0.3], [0.28, 0.06, 0.35], 0xb5382e),
    ],
  },
  mangonel: {
    id: 'mangonel',
    nameZh: '投石車',
    nameEn: 'Mangonel',
    descZh: '一次射出 4 至 6 顆散彈，傷害依據散彈數量平分；盾兵可反彈光束。\n\n公雞必殺率 10%。',
    speed: 7,
    wheels: 4,
    maxHp: 10000,
    pivot: [0, 1.3, 0],
    muzzleLen: 2.3,
    radius: 1.4,
    wooden: true,
    selectable: true,
    parts: [
      // Low timber frame on four wheels.
      box('body', 'hull', [0, 0.7, 0], [1.7, 0.45, 3.2], 0x8a5c30),
      wheel(0, [-1.05, 0.5, 0.72], [0.3, 1.0, 1.0], SHADOW_OAK),
      wheel(1, [1.05, 0.5, 0.72], [0.3, 1.0, 1.0], SHADOW_OAK),
      wheel(2, [-1.05, 0.5, -0.72], [0.3, 1.0, 1.0], SHADOW_OAK),
      wheel(3, [1.05, 0.5, -0.72], [0.3, 1.0, 1.0], SHADOW_OAK),
      ...[-1.23, 1.23].flatMap((x) => [-0.72, 0.72].flatMap((z) => [
        deco('hull', [x, 0.5, z], [0.1, 0.98, 0.6], PALE_OAK),
        deco('hull', [x, 0.5, z], [0.09, 0.6, 0.98], PALE_OAK),
        deco('hull', [x + Math.sign(x) * 0.07, 0.5, z], [0.1, 0.24, 0.24], IRON),
      ])),
      ...pair('hull', [0.6, 0.99, 0], [0.2, 0.14, 3.34], OAK),
      deco('hull', [0, 0.99, -1.55], [1.78, 0.16, 0.22], DARK_OAK),
      deco('hull', [0, 0.99, 1.55], [1.78, 0.16, 0.22], DARK_OAK),
      deco('hull', [0, 0.5, -0.72], [2.0, 0.14, 0.14], IRON),
      deco('hull', [0, 0.5, 0.72], [2.0, 0.14, 0.14], IRON),
      // Uprights, their braces and the padded crossbar that stops the arm.
      box('body', 'hull', [-0.7, 1.4, 0], [0.25, 1.0, 0.5], OAK),
      box('body', 'hull', [0.7, 1.4, 0], [0.25, 1.0, 0.5], OAK),
      ...steps('hull', [-0.7, 1.05, 0.95], [-0.7, 1.75, 0.25], 2, [0.18, 0.4, 0.38], DARK_OAK),
      ...steps('hull', [0.7, 1.05, 0.95], [0.7, 1.75, 0.25], 2, [0.18, 0.4, 0.38], DARK_OAK),
      deco('hull', [0, 2.0, 0], [1.7, 0.25, 0.3], DARK_OAK),
      deco('hull', [0, 2.0, 0.18], [0.7, 0.3, 0.1], ROPE),
      // Winch.
      deco('hull', [0, 1.2, -1.35], [1.3, 0.2, 0.2], DARK_OAK),
      ...pair('hull', [0.6, 1.1, -1.35], [0.16, 0.34, 0.22], IRON),
      // Twisted rope coils around the foot of the throwing arm.
      box('turret', 'turret', [0, 1.15, 0], [0.9, 0.45, 0.6], ROPE),
      ...pair('turret', [0.52, 1.15, 0], [0.14, 0.62, 0.74], 0xc2a96a),
      // Throwing arm and bucket, loaded: pulled back to the rear. They turn with the aim but do not
      // pitch, so they never swing into the ground.
      box('barrel', 'turret', [0, 1.18, -0.9], [0.3, 0.3, 2.2], OAK),
      deco('turret', [0, 1.18, -0.5], [0.36, 0.36, 0.1], IRON),
      deco('turret', [0, 1.18, -0.95], [0.36, 0.36, 0.1], IRON),
      box('barrel', 'turret', [0, 1.21, -1.72], [0.8, 0.4, 0.6], DARK_OAK),
      ...pair('turret', [0.44, 1.41, -1.72], [0.1, 0.22, 0.66], DARK_OAK),
      deco('turret', [0, 1.41, -2.06], [0.8, 0.22, 0.08], IRON),
      deco('turret', [0, 1.51, -1.72], [0.5, 0.35, 0.4], 0x8b8b8b),
    ],
  },
  trebuchet: {
    id: 'trebuchet',
    nameZh: '巨型投石機',
    nameEn: 'Trebuchet',
    descZh: '可看到完整彈道與著彈點，盾兵可反彈光束。\n\n薛西弗斯的巨石必殺率 20%。',
    speed: 6,
    wheels: 4,
    maxHp: 10000,
    pivot: [0, 2.8, 0],
    muzzleLen: 2.9,
    radius: 1.6,
    wooden: true,
    selectable: true,
    parts: [
      // Base sled on four wheels.
      box('body', 'hull', [0, 0.6, 0], [1.9, 0.4, 3.8], DARK_OAK),
      wheel(0, [-1.1, 0.4, 1.3], [0.3, 0.8, 0.8], SHADOW_OAK),
      wheel(1, [1.1, 0.4, 1.3], [0.3, 0.8, 0.8], SHADOW_OAK),
      wheel(2, [-1.1, 0.4, -1.3], [0.3, 0.8, 0.8], SHADOW_OAK),
      wheel(3, [1.1, 0.4, -1.3], [0.3, 0.8, 0.8], SHADOW_OAK),
      ...[-1.28, 1.28].flatMap((x) => [-1.3, 1.3].map((z) => deco('hull', [x, 0.4, z], [0.08, 0.44, 0.44], PALE_OAK))),
      ...pair('hull', [0.75, 0.3, 0], [0.25, 0.2, 4.4], OAK),
      ...pair('hull', [0.75, 0.5, 2.2], [0.25, 0.3, 0.2], OAK),
      deco('hull', [0, 0.88, -1.65], [1.9, 0.16, 0.25], OAK),
      // Tall A-frame.
      box('body', 'hull', [-0.8, 1.8, 0], [0.3, 2.2, 0.8], OAK),
      box('body', 'hull', [0.8, 1.8, 0], [0.3, 2.2, 0.8], OAK),
      ...[-0.83, 0.83].flatMap((x) => [-1.6, 1.6].flatMap(
        (z) => steps('hull', [x, 0.8, z], [x, 2.75, z * 0.1], 3, [0.22, 0.72, 0.56], PALE_OAK),
      )),
      ...pair('hull', [1.01, 2.8, 0], [0.12, 0.3, 0.3], IRON),
      // Winch drums with crank handles.
      ...pair('hull', [1.08, 1.15, 0], [0.26, 0.46, 0.46], ROPE),
      ...pair('hull', [1.25, 1.15, 0], [0.08, 0.8, 0.1], DARK_OAK),
      deco('hull', [0, 1.0, -1.2], [1.2, 0.4, 0.9], ROPE),
      // Long beam, hanging counterweight and sling.
      box('turret', 'turret', [0, 2.8, 0], [1.1, 0.4, 0.4], IRON),
      box('barrel', 'barrel', [0, 2.8, 0.9], [0.35, 0.35, 4.0], OAK),
      box('turret', 'barrel', [0, 2.6, -1.3], [0.9, 0.9, 0.8], 0x4a4e57),
      deco('barrel', [0, 2.6, -1.55], [0.96, 0.96, 0.1], DARK_OAK),
      deco('barrel', [0, 2.6, -1.05], [0.96, 0.96, 0.1], DARK_OAK),
      ...pair('barrel', [0.2, 2.55, 2.95], [0.05, 0.5, 0.05], ROPE),
      deco('barrel', [0, 2.3, 2.95], [0.55, 0.14, 0.45], ROPE),
      deco('barrel', [0, 2.46, 2.95], [0.32, 0.24, 0.32], 0x8b8b8b),
    ],
  },
  howitzer: {
    id: 'howitzer',
    nameZh: '榴彈砲 M1918',
    nameEn: 'Howitzer M1918',
    descZh: '受到直接攻擊時有 10% 機率閃避（需有移動能量），最多消耗 5 點移動能量。',
    speed: 9,
    wheels: 2,
    maxHp: 10000,
    pivot: [0, 1.3, 0],
    muzzleLen: 2.3,
    radius: 1.3,
    selectable: true,
    parts: [
      box('body', 'hull', [0, 0.8, 0], [1.1, 0.5, 1.0], 0x5c6b3c),
      // Trail legs with spades.
      box('body', 'hull', [-0.4, 0.5, -1.2], [0.25, 0.25, 1.9], 0x4c5932),
      box('body', 'hull', [0.4, 0.5, -1.2], [0.25, 0.25, 1.9], 0x4c5932),
      ...pair('hull', [0.4, 0.35, -2.2], [0.4, 0.45, 0.14], IRON),
      deco('hull', [0, 0.55, -1.75], [1.1, 0.12, 0.12], IRON),
      deco('hull', [0, 0.65, 0], [1.6, 0.14, 0.14], IRON),
      wheel(0, [-0.9, 0.65, 0], [0.3, 1.3, 1.3], 0x4a3320),
      wheel(1, [0.9, 0.65, 0], [0.3, 1.3, 1.3], 0x4a3320),
      ...spokes([-0.9, 0.65, 0], [0.3, 1.3, 1.3], 0x9a6c42),
      ...spokes([0.9, 0.65, 0], [0.3, 1.3, 1.3], 0x9a6c42),
      // Gun shield, elevation wheel and sight.
      box('turret', 'turret', [-0.55, 1.5, 0.45], [0.7, 1.1, 0.15], 0x6f8048),
      box('turret', 'turret', [0.55, 1.5, 0.45], [0.7, 1.1, 0.15], 0x6f8048),
      ...pair('turret', [0.55, 2.09, 0.42], [0.72, 0.1, 0.22], 0x5c6b3c),
      ...pair('turret', [0.55, 0.9, 0.55], [0.6, 0.16, 0.1], 0x5c6b3c),
      ...pair('turret', [0.78, 1.5, 0.54], [0.08, 0.8, 0.05], IRON),
      deco('turret', [-0.42, 1.15, -0.1], [0.08, 0.36, 0.36], IRON),
      deco('turret', [-0.3, 1.85, 0.2], [0.1, 0.32, 0.14], 0x2b2b2b),
      box('barrel', 'barrel', [0, 1.3, 0.85], [0.4, 0.4, 2.7], 0x3f4838),
      box('barrel', 'barrel', [0, 1.3, -0.5], [0.55, 0.55, 0.5], IRON),
      deco('barrel', [0, 1.6, 0.4], [0.25, 0.2, 1.4], IRON),
      deco('barrel', [0, 1.3, 2.16], [0.52, 0.52, 0.14], IRON),
      // Ammunition crate.
      deco('hull', [0.95, 0.18, -1.55], [0.4, 0.36, 0.6], 0x8a6a3b),
      deco('hull', [0.87, 0.43, -1.55], [0.12, 0.14, 0.5], 0xc7a13a),
      deco('hull', [1.04, 0.43, -1.55], [0.12, 0.14, 0.5], 0xc7a13a),
    ],
  },
  mortar: {
    id: 'mortar',
    nameZh: '斯托克斯迫擊砲',
    nameEn: 'Stokes Mortar',
    descZh: '體積小、速度最快，30% 機率閃避直接攻擊。但被直接命中必為 1.5 倍傷害。',
    speed: 10,
    wheels: 0,
    maxHp: 10000,
    pivot: [0, 0.6, 0],
    muzzleLen: 1.6,
    radius: 0.9,
    selectable: true,
    parts: [
      // Base plate with ribs and corner spikes.
      box('body', 'hull', [0, 0.15, 0], [1.4, 0.3, 1.6], 0x4b4f55),
      ...pair('hull', [0.25, 0.32, 0], [0.1, 0.06, 1.45], IRON),
      ...pair('hull', [0.72, 0.1, -0.82], [0.2, 0.2, 0.2], 0x2f3338),
      ...pair('hull', [0.72, 0.1, 0.82], [0.2, 0.2, 0.2], 0x2f3338),
      // Ammunition boxes with a bomb on each.
      box('body', 'hull', [-0.55, 0.45, -0.5], [0.3, 0.5, 0.5], 0x8a6a3b),
      box('body', 'hull', [0.55, 0.45, -0.5], [0.3, 0.5, 0.5], 0x8a6a3b),
      ...pair('hull', [0.55, 0.73, -0.5], [0.34, 0.08, 0.54], 0x6b5230),
      ...pair('hull', [0.55, 0.84, -0.5], [0.15, 0.15, 0.4], 0x56632f),
      box('turret', 'turret', [0, 0.45, 0], [0.6, 0.4, 0.6], 0x2f3338),
      deco('turret', [-0.4, 0.8, 0.2], [0.14, 0.2, 0.2], 0x1d201d),
      box('barrel', 'barrel', [0, 0.6, 0.75], [0.36, 0.36, 1.7], 0x73808c),
      deco('barrel', [0, 0.6, 0.35], [0.42, 0.42, 0.08], 0x2f3338),
      deco('barrel', [0, 0.6, 1.0], [0.42, 0.42, 0.08], 0x2f3338),
      deco('barrel', [0, 0.6, 1.5], [0.46, 0.46, 0.2], 0xc7a13a),
      // Bipod.
      ...pair('turret', [0.3, 0.5, 0.55], [0.1, 0.7, 0.1], 0x2f3338),
      deco('turret', [0, 0.36, 0.55], [0.7, 0.07, 0.07], IRON),
      ...pair('turret', [0.32, 0.16, 0.6], [0.2, 0.07, 0.24], IRON),
    ],
  },
  tiger2: {
    id: 'tiger2',
    nameZh: '虎王坦克',
    nameEn: 'Tiger II',
    descZh: '厚重裝甲，直接攻擊傷害減半。\n\n每回合有 10% 機率故障無法移動。',
    speed: 6,
    wheels: 2,
    maxHp: 10000,
    pivot: [0, 1.95, 0],
    muzzleLen: 3.1,
    radius: 1.6,
    selectable: true,
    parts: [
      box('body', 'hull', [0, 0.95, 0], [1.7, 0.9, 3.8], 0xb59a5b),
      box('body', 'hull', [0, 1.3, -0.3], [2.5, 0.35, 3.0], 0xa58a4d),
      // One continuous track per side.
      wheel(0, [-1.15, 0.5, 0], [0.55, 1.0, 3.9], 0x3b372f),
      wheel(1, [1.15, 0.5, 0], [0.55, 1.0, 3.9], 0x3b372f),
      ...track([-1.15, 0.5, 0], [0.55, 1.0, 3.9], 4, 0xa58a4d),
      ...track([1.15, 0.5, 0], [0.55, 1.0, 3.9], 4, 0xa58a4d),
      // Track guards, engine deck, exhausts and hatches.
      ...pair('hull', [1.18, 1.18, 1.72], [0.64, 0.07, 0.62], 0x8f7743),
      deco('hull', [0, 1.51, -1.55], [1.5, 0.08, 0.45], 0x4d4636),
      ...pair('hull', [0.5, 1.3, -1.96], [0.22, 0.6, 0.2], 0x7a3f28),
      ...pair('hull', [0.45, 1.5, 0.96], [0.4, 0.07, 0.4], 0x8f7743),
      box('turret', 'turret', [0, 1.95, -0.3], [1.5, 0.95, 2.0], 0xb59a5b),
      deco('turret', [0, 1.95, -1.5], [1.15, 0.7, 0.45], 0xa58a4d),
      deco('turret', [0, 1.95, 0.75], [0.72, 0.62, 0.22], 0x8f7743),
      deco('turret', [0.35, 2.5, -0.6], [0.5, 0.2, 0.5], 0x6f7a44),
      deco('turret', [0.35, 2.63, -0.6], [0.3, 0.08, 0.3], 0x3b372f),
      deco('turret', [-0.55, 2.9, -1.05], [0.04, 1.0, 0.04], 0x1d201d),
      ...pair('turret', [0.77, 1.95, -0.4], [0.06, 0.5, 0.9], 0x6f7a44),
      // Gun and muzzle brake.
      box('barrel', 'barrel', [0, 1.95, 1.8], [0.3, 0.3, 2.3], 0x8f7743),
      box('barrel', 'barrel', [0, 1.95, 2.9], [0.45, 0.4, 0.4], 0x3b372f),
      deco('barrel', [0, 1.95, 3.14], [0.36, 0.32, 0.1], 0x8f7743),
      deco('hull', [0, 1.0, 1.95], [0.4, 0.3, 0.1], 0x3b372f),
    ],
  },
  abrams: {
    id: 'abrams',
    nameZh: '艾布拉姆斯 M1E3',
    nameEn: 'Abrams M1E3',
    descZh: '自動機槍有 10% 機率擋下直接攻擊，對公雞提升至 30%。',
    speed: 6,
    wheels: 2,
    maxHp: 10000,
    pivot: [0, 1.6, 0],
    muzzleLen: 2.9,
    radius: 1.6,
    selectable: true,
    parts: [
      box('body', 'hull', [0, 0.8, 0], [1.7, 0.7, 3.7], 0x8c9a86),
      box('body', 'hull', [0, 1.1, -0.2], [2.6, 0.2, 3.2], 0x7a8874),
      // One continuous track per side.
      wheel(0, [-1.15, 0.45, 0], [0.5, 0.9, 3.7], RUBBER),
      wheel(1, [1.15, 0.45, 0], [0.5, 0.9, 3.7], RUBBER),
      ...track([-1.15, 0.45, 0], [0.5, 0.9, 3.7], 4, 0x8c9a86),
      ...track([1.15, 0.45, 0], [0.5, 0.9, 3.7], 4, 0x8c9a86),
      // Track guards, engine deck, exhaust grille, driver's hatch and headlights.
      ...pair('hull', [1.18, 1.07, 1.7], [0.6, 0.07, 0.6], 0x5e6959),
      deco('hull', [0, 1.23, -1.55], [1.7, 0.08, 0.5], 0x343a34),
      deco('hull', [0, 0.85, -1.9], [1.2, 0.36, 0.1], 0x1d201d),
      deco('hull', [0, 1.23, 1.15], [0.55, 0.08, 0.4], 0x5e6959),
      ...pair('hull', [0.66, 1.1, 1.88], [0.2, 0.12, 0.08], LAMP),
      box('turret', 'turret', [0, 1.55, -0.2], [2.1, 0.65, 1.9], 0x9aa894),
      box('turret', 'turret', [0, 1.5, 0.95], [1.3, 0.45, 0.5], 0x8c9a86),
      // Bustle rack, hatches, remote gun, smoke launchers and antenna.
      deco('turret', [0, 1.6, -1.35], [1.8, 0.4, 0.4], 0x5e6959),
      deco('turret', [-0.5, 1.92, -0.1], [0.46, 0.09, 0.46], 0x5e6959),
      deco('turret', [0.55, 2.05, 0], [0.35, 0.35, 0.35], 0x343a34),
      deco('turret', [0.55, 2.1, 0.4], [0.1, 0.1, 0.6], 0x1d201d),
      ...pair('turret', [1.1, 1.72, 0.45], [0.14, 0.22, 0.4], 0x343a34),
      deco('turret', [-0.8, 2.4, -1.05], [0.04, 1.1, 0.04], 0x1d201d),
      box('barrel', 'barrel', [0, 1.6, 1.9], [0.26, 0.26, 2.0], 0x5e6959),
      box('barrel', 'barrel', [0, 1.6, 1.7], [0.38, 0.38, 0.5], 0x4d574a),
      deco('barrel', [0, 1.6, 2.86], [0.34, 0.34, 0.14], 0x343a34),
    ],
  },
  runner: {
    id: 'runner',
    nameZh: '神風坦克',
    nameEn: 'Kamikaze Tank',
    descZh: '機槍有 30% 機率擋下公雞。\n\n被擊敗時分離出神風機車繼續戰鬥。',
    speed: 4,
    wheels: 4,
    maxHp: 10000,
    pivot: [0, 1.75, 0],
    muzzleLen: 1.7,
    radius: 1.6,
    selectable: true,
    parts: [
      box('body', 'hull', [0, 0.75, 0], [1.5, 0.6, 3.2], 0x6e2f26),
      box('body', 'hull', [0, 1.2, -0.3], [1.3, 0.35, 2.0], 0x83392d),
      deco('hull', [0, 0.65, 1.75], [1.0, 0.35, 0.4], 0x4a1f19),
      wheel(0, [-1.15, 0.55, 1.2], [0.6, 1.1, 1.1], RUBBER),
      wheel(1, [1.15, 0.55, 1.2], [0.6, 1.1, 1.1], RUBBER),
      wheel(2, [-1.15, 0.65, -1.2], [0.7, 1.3, 1.3], RUBBER),
      wheel(3, [1.15, 0.65, -1.2], [0.7, 1.3, 1.3], RUBBER),
      // Hub caps.
      ...[-1, 1].flatMap((side) => [
        deco('hull', [side * 1.47, 0.55, 1.2], [0.08, 0.56, 0.56], 0x9aa0a6),
        deco('hull', [side * 1.52, 0.55, 1.2], [0.08, 0.2, 0.2], IRON),
        deco('hull', [side * 1.52, 0.65, -1.2], [0.08, 0.64, 0.64], 0x9aa0a6),
        deco('hull', [side * 1.57, 0.65, -1.2], [0.08, 0.24, 0.24], IRON),
      ]),
      // Wheel arches, side armour, ram and headlights.
      ...pair('hull', [1.05, 1.3, 1.2], [0.86, 0.14, 1.2], 0x4a1f19),
      ...pair('hull', [1.07, 1.47, -1.2], [0.9, 0.2, 1.4], 0x4a1f19),
      ...pair('hull', [0.8, 0.95, 0], [0.12, 0.55, 1.15], IRON),
      deco('hull', [0, 0.55, 2.02], [1.7, 0.2, 0.15], IRON),
      ...pair('hull', [0.6, 0.55, 2.18], [0.14, 0.14, 0.2], 0xc3cad2),
      ...pair('hull', [0.55, 0.95, 1.62], [0.24, 0.16, 0.08], LAMP),
      box('turret', 'turret', [0, 1.65, -0.1], [0.9, 0.55, 0.9], 0x4a1f19),
      deco('turret', [0, 1.97, -0.1], [0.55, 0.1, 0.55], IRON),
      deco('turret', [0, 1.7, 0.4], [0.82, 0.46, 0.1], 0x83392d),
      deco('turret', [-0.36, 2.35, -0.45], [0.04, 0.9, 0.04], 0x1d201d),
      box('barrel', 'barrel', [0, 1.75, 1.0], [0.4, 0.3, 1.4], 0x3a3f45),
      deco('barrel', [0, 1.75, 1.72], [0.3, 0.3, 0.1], 0x1d201d),
      // Booster flames and exhaust stacks.
      ...pair('hull', [0.4, 1.0, -1.75], [0.3, 0.3, 0.3], 0xff8c2e),
      ...pair('hull', [0.68, 1.62, -1.35], [0.16, 0.5, 0.16], IRON),
    ],
  },
  runnerBike: {
    id: 'runnerBike',
    nameZh: '神風機車',
    nameEn: 'Kamikaze Bike',
    descZh: '從神風坦克分離出的機車，只有 3000 點生命。',
    speed: 7,
    wheels: 2,
    maxHp: 3000,
    pivot: [0, 1.25, 0],
    muzzleLen: 1.5,
    radius: 1.0,
    selectable: false,
    parts: [
      wheel(0, [0, 0.5, 1.1], [0.5, 1.0, 1.0], RUBBER),
      wheel(1, [0, 0.5, -1.1], [0.5, 1.0, 1.0], RUBBER),
      // Hubs show on both faces.
      deco('hull', [0, 0.5, 1.1], [0.58, 0.46, 0.46], 0x9aa0a6),
      deco('hull', [0, 0.5, -1.1], [0.58, 0.46, 0.46], 0x9aa0a6),
      deco('hull', [0, 0.5, 1.1], [0.66, 0.16, 0.16], IRON),
      deco('hull', [0, 0.5, -1.1], [0.66, 0.16, 0.16], IRON),
      // Fork, mudguards, engine, exhaust and lights.
      ...pair('hull', [0.31, 0.85, 0.95], [0.08, 0.72, 0.1], IRON),
      deco('hull', [0, 1.06, 1.12], [0.42, 0.08, 0.7], 0x4a1f19),
      deco('hull', [0, 1.06, -1.12], [0.42, 0.08, 0.7], 0x4a1f19),
      box('body', 'hull', [0, 0.75, 0], [0.55, 0.5, 1.3], 0x6e2f26),
      box('body', 'hull', [0, 1.05, -0.8], [0.4, 0.2, 0.8], 0x1d201d),
      deco('hull', [0, 0.45, 0], [0.42, 0.3, 0.55], IRON),
      deco('hull', [0.36, 0.52, -0.35], [0.12, 0.14, 0.95], 0xc3cad2),
      deco('hull', [0, 1.2, 0.75], [1.1, 0.12, 0.12], 0x9aa0a6),
      deco('hull', [0, 1.2, 0.86], [0.22, 0.18, 0.1], LAMP),
      deco('hull', [0, 1.06, -1.5], [0.18, 0.12, 0.08], 0xff8c2e),
      box('turret', 'turret', [0, 1.15, 0], [0.45, 0.35, 0.5], 0x4a1f19),
      deco('turret', [0, 1.27, 0.29], [0.56, 0.36, 0.06], 0x83392d),
      box('barrel', 'barrel', [0, 1.25, 0.8], [0.25, 0.25, 1.4], 0x3a3f45),
      deco('barrel', [0, 1.25, 1.46], [0.31, 0.31, 0.1], 0x1d201d),
    ],
  },
  quarryback: {
    id: 'quarryback',
    nameZh: '鎮壓重坦',
    nameEn: 'Suppressor Heavy Tank',
    descZh: '直接攻擊傷害減半。\n\n機槍有 30% 機率擋下公雞。',
    speed: 4,
    wheels: 4,
    maxHp: 10000,
    pivot: [0, 1.9, 0],
    muzzleLen: 2.7,
    radius: 1.7,
    selectable: true,
    parts: [
      box('body', 'hull', [0, 1.0, 0], [1.6, 0.8, 3.0], 0x56657a),
      box('body', 'hull', [0, 1.5, -0.7], [1.9, 0.4, 1.7], 0x46536a),
      // Four track pods.
      wheel(0, [-1.2, 0.5, 1.25], [0.8, 1.0, 1.4], 0x2c333e),
      wheel(1, [1.2, 0.5, 1.25], [0.8, 1.0, 1.4], 0x2c333e),
      wheel(2, [-1.2, 0.5, -1.25], [0.8, 1.0, 1.4], 0x2c333e),
      wheel(3, [1.2, 0.5, -1.25], [0.8, 1.0, 1.4], 0x2c333e),
      ...pod([-1.2, 0.5, 1.25], [0.8, 1.0, 1.4]),
      ...pod([1.2, 0.5, 1.25], [0.8, 1.0, 1.4]),
      ...pod([-1.2, 0.5, -1.25], [0.8, 1.0, 1.4]),
      ...pod([1.2, 0.5, -1.25], [0.8, 1.0, 1.4]),
      box('turret', 'turret', [-0.45, 1.95, -0.2], [1.2, 0.7, 1.5], 0x6b7c94),
      // The gun sits beside the crew block; its axis stays on the pivot so the aim is true.
      box('turret', 'turret', [0.35, 1.9, -0.3], [0.5, 0.5, 0.9], 0x3a4557),
      box('barrel', 'barrel', [0, 1.9, 1.5], [0.4, 0.4, 2.4], 0x3a4557),
      deco('barrel', [0, 1.9, 2.6], [0.52, 0.48, 0.2], 0x2c333e),
      deco('turret', [-0.7, 2.4, -0.2], [0.3, 0.25, 0.6], 0xe0b040),
      deco('turret', [-0.3, 2.34, -0.45], [0.4, 0.08, 0.4], 0x46536a),
      deco('turret', [-0.9, 2.75, -0.8], [0.04, 0.9, 0.04], 0x1d201d),
      // Front plate, headlights, engine deck and exhausts.
      deco('hull', [0, 1.1, 1.55], [1.2, 0.25, 0.15], 0xe0b040),
      ...pair('hull', [0.58, 1.3, 1.53], [0.22, 0.14, 0.08], LAMP),
      deco('hull', [0, 1.74, -1.2], [1.4, 0.08, 0.6], 0x2c333e),
      ...pair('hull', [0.55, 1.6, -1.65], [0.22, 0.55, 0.22], IRON),
    ],
  },
};

export const SHELLS: Record<ShellId, ShellDef> = {
  lance: {
    id: 'lance',
    nameZh: '朗基努斯之槍',
    nameEn: 'Lance of Longinus',
    quoteZh: '傳奇武器之一。其擁有者為羅馬士兵朗基努斯，沾上了聖血後獲得神力。',
    descZh: '傷害 1000，1% 機率必殺（弩砲 20%）。',
    color: 0xffe9a0,
  },
  boulder: {
    id: 'boulder',
    nameZh: '薛西弗斯的巨石',
    nameEn: "Sisyphus's Boulder",
    quoteZh: '我們必須想像薛西弗斯是幸福的，尤其是他把巨石投向你的時候。',
    descZh: '傷害 1000，爆炸半徑 2，1% 機率必殺（巨型投石機 20%）。\n\n建築物第一次裂痕、第二次缺口（最多打掉一半，僅一格者打不出）、第三次倒塌。',
    color: 0x8a8078,
  },
  rooster: {
    id: 'rooster',
    nameZh: '公雞',
    nameEn: 'Rooster',
    quoteZh: '隨處可見的公雞，一直古咕固的吵死了。',
    descZh: '傷害 1000，1% 機率必殺（投石車 10%）。',
    color: 0xe0452f,
  },
  shell: {
    id: 'shell',
    nameZh: '普通砲彈',
    nameEn: 'Shell',
    quoteZh: '如題',
    descZh: '傷害 1000，爆炸半徑 2，留下小坑洞。\n\n建築物第一次裂痕、第二次缺口（最多打掉一半，僅一格者打不出）、第三次倒塌。',
    color: 0x3c4048,
  },
  beam: {
    id: 'beam',
    nameZh: '破壞死光',
    nameEn: 'Destroyer Death Ray',
    quoteZh: '看到紫光鎖定沒多久就射過來了，躲都躲不掉QwQ',
    descZh: '傷害 3000，直線射程 50，無法閃避；發射後冷卻 1 回合。\n\n會被盾兵反彈，自己受 2000 傷害；盾牌反彈後失效 2 回合。',
    color: 0xa24bff,
  },
  bomb1910: {
    id: 'bomb1910',
    nameZh: '美國製造，一九一零',
    nameEn: 'Made in the USA, 1910',
    quoteZh: '碰！一響，它就沒了。所以，不帶走幾條人命，那就是卑鄙的浪費！',
    descZh: '落地後滾動，首次碰到地面、物體或車輛後 3 秒爆炸。\n\n唯一的例外是撞上駁船或船上的貨櫃，會立刻爆炸。\n\n落入噴泉、水柱，或什麼都沒碰到就飛出地圖則不會爆炸。\n\n半徑 5 內受 500 傷害，留下大坑洞。\n\n波及的建築物直接倒塌（投石車要兩次）。',
    color: 0x4f6b3a,
  },
  molotov: {
    id: 'molotov',
    nameZh: '莫洛托夫雞尾酒',
    nameEn: 'Molotov Cocktail',
    quoteZh: '雞尾酒你一定喝過很多，可是你知道世界上有一種不能喝的雞尾酒嗎？',
    descZh: '傷害 500，碎成 4 塊火球並引燃目標。\n\n燃燒最多 3 層，持續 4 回合。',
    color: 0xff7a1f,
  },
  mjolnir: {
    id: 'mjolnir',
    nameZh: '雷神之鎚',
    nameEn: 'Mjölnir',
    quoteZh: '索爾的戰鎚，擲出必中，雷霆隨之而至。所以我們總是先被閃電打到，才聽到雷霆聲…',
    descZh: '傷害 1000。落地或擊中後對半徑 5 放出電擊，不造成傷害，範圍內 30% 機率麻痺一回合（無法移動、攻擊）。',
    color: 0x8fd0ff,
  },
  sword: {
    id: 'sword',
    nameZh: '蜀山飛劍',
    nameEn: 'Flying Sword of Shu',
    quoteZh: '蜀山御劍術高階劍法。以氣御劍、劍意降魔，凝聚靈氣化作劍芒如雨直落',
    descZh: '飛行過半時分成 5 把劍，平分 1000 傷害。\n\n落地後留在場上成為障礙物，砲彈擊中或載具碰撞即破壞；輪子或履帶撞上時該輪受損。',
    color: 0x7fe8d8,
  },
};
