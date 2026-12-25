// Traditional Chinese. This table defines the key set: every other language must match it.
import type { ShellId, VehicleId } from '../contract';
import { SHELLS, VEHICLES } from '../sim/data';

// The Chinese names and texts live in data.ts; they are read from there, not copied.
const vehicles = Object.fromEntries(
  Object.values(VEHICLES).flatMap((v) => [
    [`vehicle.${v.id}.name`, v.nameZh],
    [`vehicle.${v.id}.desc`, v.descZh],
  ]),
) as Record<`vehicle.${VehicleId}.${'name' | 'desc'}`, string>;

const shells = Object.fromEntries(
  Object.values(SHELLS).flatMap((s) => [
    [`shell.${s.id}.name`, s.nameZh],
    [`shell.${s.id}.desc`, s.descZh],
    [`shell.${s.id}.quote`, s.quoteZh],
  ]),
) as Record<`shell.${ShellId}.${'name' | 'desc' | 'quote'}`, string>;

export const zhTW = {
  ...vehicles,
  ...shells,

  /** This language's part of the switch button label. */
  'lang.short': '中文',

  'title.sub': '預備、瞄準、開火',
  'menu.start': '開始遊戲',
  'menu.install': '安裝遊戲',
  'menu.back': '返回',
  'menu.pickVehicle': '選擇載具',
  'menu.pickShell': '選擇起始砲彈',
  'menu.stats': '速度 {speed}　輪子 {wheels}',
  'menu.quote': '「{quote}」',
  'menu.record': '勝 {wins}　敗 {losses}',
  'result.won': '勝利',
  'result.lost': '戰敗',
  'result.again': '再玩一次',

  'tool.soundOn': '音效開',
  'tool.soundOff': '音效關',
  'tool.fullscreen': '全螢幕',
  'tool.quit': '新對戰',
  'hint.addToHome': '安裝遊戲即可全螢幕遊玩：\n1. 點「分享」\n2. 選「加入主畫面」\n3. 從主畫面的圖示開啟遊戲',
  'hint.openInSafari': '這個瀏覽器可能沒有「加入主畫面」，請先用 Safari 開啟此網頁。',
  'hint.close': '知道了',
  'confirm.quit': '確定要放棄這場對戰嗎？',
  'confirm.yes': '確定',
  'confirm.no': '取消',
  'screen.rotate': '請將手機轉為橫向',

  'hud.player': '玩家',
  'hud.computer': '電腦',
  'hud.hp': '{left} / {max}　{share}%',
  'hud.broken': '故障',
  'hud.brokenSelf': '故障：本回合無法移動',
  'hud.energy': '能量 {energy}',
  'hud.speed': '速度 {speed}',
  'hud.burn': '燃燒 {stacks} 層',
  'hud.shieldReady': '盾牌就緒',
  'hud.shieldDown': '盾牌失效 {turns} 回合',
  'hud.shieldDownLast': '盾牌失效 {turns} 回合',
  'hud.cooling': '冷卻 {turns} 回合',
  'hud.yourTurn': '你的回合',
  'hud.computerTurn': '電腦回合',
  'hud.banner': '{owner}　{phase}',
  'hud.dodge': '快閃！',
  'hud.countdown': '驟死倒數：{turns} 回合',
  'hud.countdownLast': '驟死倒數：{turns} 回合',
  'phase.move': '移動',
  'phase.aim': '瞄準',
  'phase.flight': '砲彈飛行中',
  'phase.over': '戰鬥結束',
  'action.aim': '瞄準',
  'action.fire': '開火',
  'action.pass': '跳過回合',
  'picker.close': '關閉',
  'picker.title': '更換砲彈',
  'picker.left': '可更換 {count} 次',

  'aim.up': '抬高砲管',
  'aim.down': '降低砲管',
  'aim.left': '向左轉',
  'aim.right': '向右轉',
  'gauge.elevation': '仰角',
  'gauge.left': '左 {deg}°',
  'gauge.right': '右 {deg}°',
  'gauge.range': '距離 {blocks} 格',

  // {who} is one of the two who.* words.
  'who.player': '我方',
  'who.computer': '敵方',
  'banner.who.player': '我方',
  'banner.who.computer': '敵方',
  'banner.dodged': '閃避成功',
  'banner.blocked': '機槍攔截',
  'banner.kill': '必殺！',
  'banner.reflect': '反射！',
  'banner.blast': '爆炸波及',
  'banner.turret': '砲塔命中',
  'banner.barrel': '砲管命中',
  'banner.track': '履帶命中',
  'banner.wheel': '輪子命中',
  'banner.body': '車體命中',
  'banner.hit': '命中',
  // One character inside the hit badge.
  'badge.dodged': '閃',
  'badge.blocked': '攔',
  'badge.kill': '殺',
  'badge.reflect': '反',
  'badge.blast': '爆',
  'badge.turret': '塔',
  'badge.barrel': '管',
  'badge.track': '履',
  'badge.wheel': '輪',
  'badge.body': '車',
  'badge.hit': '中',

  'toast.fired': '敵方發射：{shell}',
  'toast.zoneDamaged': '{who}{zone}受損：{effects}',
  'toast.wheelLost': '{who}輪子被擊毀，速度 -1',
  'toast.burn': '{who}燃燒 {stacks} 層',
  'toast.burnOut': '{who}火焰熄滅',
  'toast.breakdown': '{who}{vehicle}故障，本回合無法移動',
  'toast.transform': '{who}{from}分離出{to}！',
  'toast.passed': '敵方跳過回合',
  'toast.shieldDown': '{who}盾牌失效 {turns} 回合',
  'toast.shieldReady': '{who}盾牌恢復',
  'toast.noShellChange': '無法更換砲彈',
  'toast.noFullscreen': '無法切換全螢幕',
  'toast.suddenDeath': '驟死判定：血量較高者獲勝',
  'toast.updateReady': '新版本已就緒：本場結束後載入',

  // A damaged wheel or track zone, for {zone} above.
  'zone.plain': '{part}',
  'zone.side': '{side}側{part}',
  'zone.end': '{end}{part}',
  'zone.sideEnd': '{side}{end}{part}',
  'side.left': '左',
  'side.right': '右',
  'end.front': '前',
  'end.rear': '後',
  'part.track': '履帶',
  'part.wheel': '輪',
  'part.wheels': '輪子',
  'effect.pull': '行進會向{side}偏',
  'effect.turn': '轉向變慢',
  'effect.energy': '移動更耗能量',
  'effect.separator': '、',

  'error.webgl': '此裝置無法啟動 3D 繪圖，無法開始遊戲。',
};

export type MessageKey = keyof typeof zhTW;
export type Messages = Record<MessageKey, string>;
