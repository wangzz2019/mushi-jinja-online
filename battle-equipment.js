'use strict';

// The catalog uses card_type=術 and color=強化 for attachments. The printed
// number is stable across reprints in this catalog. All state belongs to an
// individual attachment, even when both copies are on the same host.
const both = value => ({hp:value, attack:value});
const noEffects = (g, u, c) => u.noSkills || [1, 2].every(n => {
  const passive = /^[<＜]/.test(c['skill'+n+'_name'] || '');
  return !c['skill'+n+'_text'] || (passive && !g.has(u, c['skill'+n+'_name'].slice(1,-1)));
});
const byFamily = pattern => (g, u, c) => pattern.test(c.description?.split('。')[0] || '');
const byColor = color => (g, u, c) => (u.color || c.color) === color;
const larva = (g, u, c) => c.name.includes('（幼虫）');
const rules = {
  100: {attack:500}, 101: {chooseColor:true}, 102: {shield:true}, 103: {hp:800},
  106: {retaliate:true}, 107: {attack:300}, 108: {hp:500},
  109: {taunt:true}, 110: {blockTerritory:true}, 111: {noJump:true},
  112: {color:'赤'}, 113: {color:'青'}, 114: {color:'緑'},
  176: {noWeakness:true}, 177: {blockOneHit:true}, 178: both(300), 179: both(500),
  180: {from:'hand', noAttack:true, expires:true},
  231: both(700), 232: both(200),
  233: {from:'discard', two:true, linked:true, noPassive:true},
  234: {dodge:true, recover:'always'},
  291: {attack:400}, 292: {attack:700}, 293: {hp:600}, 294: {hp:1000},
  295: {attack:1000}, 296: {spellTaunt:true}, 297: {reap:true},
  298: {copyBuff:true}, 299: {returnKillToDeck:true},
  355: {...both(100), noSpellHaste:true}, 356: {...both(300), noPassive:true},
  357: {...both(400), accepts:noEffects, recover:'attack'},
  358: {...both(800), accepts:noEffects, recover:'attack'},
  359: {accepts:byColor('赤'), extraAttack:true, noTerritoryHit:true},
  360: {accepts:byColor('青'), preventFirstDamage:true},
  361: {accepts:byColor('緑'), feedBonus:true},
  362: {...both(800), accepts:byFamily(/バチ科$/)},
  363: {from:'discard', noPassive:true},
  364: {...both(400), accepts:larva, recover:'attack'},
  422: both(1000), 423: both(200), 424: {...both(300), silenceAll:true},
  425: {...both(300), accepts:byFamily(/^カミキリムシ科$/), noWeakness:true},
  426: {...both(300), accepts:byFamily(/(トンボ|ヤンマ)科$/)},
  427: {chooseColor:true, accepts:byFamily(/ナナフシ科$/), recover:'attack'},
  428: {...both(700), noEnemySpellDamage:true, expires:true},
  488: {...both(1000), turnFeed:true},
  489: {attack:600, accepts:noEffects, recover:'feed'},
  490: {attack:300, accepts:noEffects, recover:'feed'},
  491: {...both(500), damage:1000}, 492: {...both(300), damage:600},
  493: {...both(500), recover:'supply'},
  548: {hideEnemy:true}, 549: {...both(400), accepts:byFamily(/ムカデ科$/), chain:true},
  550: {...both(100), recover:'draw'}, 551: {...both(100), noRevive:true},
  552: {mirror:true, taunt:true}, 553: {hp:400},
  554: {...both(-100), from:'discard', linked:true, maxCost:3, noSkills:true},
  555: {copyColor:true}
};
const rule = c => c?.color === '強化' ? rules[c.card_no_all] : undefined;
const hostCard = (g, u) => g.card(u.copyId || u.card_id);
const member = (p, u) => p.field.includes(u);
const colors = {key:'color',label:'変更する色',options:['赤','青','緑'].map(value => ({label:value,value}))};
const states = new WeakMap();
function records(u) {
  if (!states.has(u)) states.set(u, []);
  return states.get(u);
}
function snapshot(g, u) {
  return u.equipment.map((id, index) => ({
    id, index, def:rule(g.card(id)) || {}, state:records(u)[index] || {}
  }));
}

function eligible(g,p,u,c) {
  const def = rule(c);
  if (!u || !def || def.from || !g.units(p).includes(u)) return false;
  if (u.equipment.length && (g.has(u,'極美蝶') || g.has(u,'大太刀二刀流'))) return false;
  if (def.accepts && !def.accepts(g, u, hostCard(g,u))) return false;
  if ((def.copyColor || def.mirror) && g.units(p).length < 2) return false;
  if (def.copyBuff && !g.units(p).some(x => x.equipment.length)) return false;
  return true;
}

function flags(g,p,u) {
  const items = snapshot(g,u);
  const flag = key => items.some(x => x.def[key]);
  const result = {};
  for (const key of ['noWeakness','noAttack','noPassive','taunt','spellTaunt',
      'noEnemySpellDamage','extraAttack','noTerritoryHit','noJump','blockTerritory',
      'noRevive','noSpellHaste','preventFirstDamage','returnKillToDeck','retaliate','reap']) {
    result[key] = flag(key);
  }
  result.dodge = items.some(x => x.def.dodge && x.state.until === g.room.turnNumber);
  return result;
}

function baseModifiers(p, def, state) {
  if (def.feedBonus) return both(p.feed.length >= 6 ? 800 : 400);
  const m = {hp:def.hp || 0, attack:def.attack || 0};
  if (def.color || state.color) m.color = def.color || state.color;
  if (state.bonus) Object.assign(m, state.bonus);
  return m;
}

function modifiers(g,p,u,c,index) {
  const def = rule(c);
  if (!def) return {};
  // The slot disambiguates two copies of an attachment that copies a buff.
  const slot = index ?? u.equipment.lastIndexOf(c.card_id);
  const m = baseModifiers(p, def, records(u)[slot] || {});
  if (g.has(u,'大太刀二刀流')) { m.hp *= 2; m.attack *= 2; }
  return m;
}

function link(g,p,u,c,state) {
  records(u)[u.equipment.length] = state;
  g.attach(p,u,c.card_id);
}

function revivePlan(g,p,c,def) {
  const allowed = t => t.card_type === '虫' && (def.maxCost == null || t.cost <= def.maxCost);
  const pick = (key,label) => g.zoneChoice(p,def.from,key,label,allowed);
  const choices = [pick('host',def.from === 'hand' ? '手札から選ぶ虫' : '捨て札から選ぶ装着先')];
  if (def.two) choices.push(pick('partner','同時に場に出す虫'));
  const error = def.from === 'discard' && !g.canRevive() ? '捨て札から虫を場に出せません'
    : def.two && choices[0].options.length < 2 ? '捨て札に虫が2つ必要です' : null;
  return {
    error,
    choices,
    validate(v) {
      if (error) return error;
      if (def.two && v.host === v.partner) return '別の虫を2つ選んでください';
    },
    run(v,opts={}) {
      const zone = p[def.from];
      const indices = def.two ? [Number(v.host), Number(v.partner)] : [Number(v.host)];
      const ids = indices.map(i => zone[i]);
      for (const i of indices.sort((a,b) => b-a)) zone.splice(i,1);
      const linked = ids.map(id => g.summon(p,id,{
        source:'equipment', noPassive:!!def.noPassive, noSkills:!!def.noSkills,
        destroyAtEnd:!!opts.fromTerritory
      }));
      const host = linked[0];
      if (host && member(p,host)) link(g,p,host,c,{linked});
      else p.discard.push(c.card_id);
      return true;
    }
  };
}

function copyOptions(g,p) {
  const options = [];
  for (const u of g.units(p)) {
    for (const {id,index} of snapshot(g,u)) {
      const card = g.card(id);
      options.push(g.cardOption(u.instanceId+'#'+index,
        hostCard(g,u).name+' ・ '+card.name+' ('+(index+1)+')',p,'equipment',id,u));
    }
  }
  return {key:'copy',label:'修正値を写す強化カード',options};
}
function copyBonus(g,p,value) {
  const [instance,slot] = value.split('#');
  const source = g.unit(p, instance);
  const entry = snapshot(g,source)[Number(slot)];
  const {hp,attack} = baseModifiers(p,entry.def,entry.state);
  return {copy:entry.state, bonus:{hp,attack}};
}

function plan(g,p,c) {
  const def = rule(c);
  if (!def) return null;
  if (def.from) return revivePlan(g,p,c,def);
  const choices = [g.fieldChoice(p,'targetId','強化する虫',u => eligible(g,p,u,c))];
  if (def.chooseColor) choices.push(colors);
  if (def.copyColor || def.mirror) choices.push(g.fieldChoice(p,'otherId','写す元の虫'));
  if (def.copyBuff) choices.push(copyOptions(g,p));
  const flips = [];
  if (def.turnFeed) {
    const feed = g.zoneChoice(p,'feed','flip','裏返すエサ',()=>true,true);
    for (const {value,label} of feed.options) {
      flips.push({...feed,key:'flip'+value,label,options:[{value,label:'裏向きにする（コスト −1）'}]});
    }
    choices.push(...flips);
  }
  const selected = v => flips.map(f => v[f.key]).filter(x => x != null && x !== '');
  return {
    choices,
    validate(v) {
      if (v.otherId && v.otherId === v.targetId) return '別の虫を2つ選んでください';
      if (new Set(selected(v)).size !== selected(v).length) return '別々のエサを選んでください';
    },
    cost(v = {}) {
      const u = v.targetId && g.unit(p,v.targetId);
      let amount = c.cost - selected(v).length;
      if (u) {
        if (g.has(u,'極美蝶')) amount -= 4;
        if (g.has(u,'偉大な力') || g.has(u,'金色甲殻')) amount--;
      }
      return Math.max(0,amount);
    },
    onPay(v) {
      for (const i of selected(v)) g.flip(p,'feed',Number(i));
    },
    run(v) {
      const u = g.unit(p, v.targetId);
      const state = {paid:!!g.paid};
      if (def.chooseColor) state.color = v.color;
      if (def.copyBuff) Object.assign(state, copyBonus(g,p,v.copy));
      if (def.copyColor || def.mirror) {
        const other = g.unit(p,v.otherId);
        if (def.copyColor) state.color = other.color;
        if (def.mirror) {
          state.mirror = other;
          state.color = g.card(other.card_id).color;
          u.copyId = other.card_id;
        }
      }
      link(g,p,u,c,state);
      return true;
    }
  };
}

function onAttach(g,p,u,id) {
  const index = u.equipment.length - 1;
  const c = g.card(id), def = rule(c);
  if (!def) return;
  const state = records(u)[index] ??= {};
  const attached = () => member(p,u) && records(u).includes(state);
  const opponent = g.other(p);
  if (def.from === 'hand' && state.linked && g.has(u,'黄金羽化') && !g.any('危険察知')) {
    g.detach(p,u,index);
    g.mod(u,{hp:700, attack:300},Infinity);
    return;
  }
  if (def.expires || def.dodge) {
    state.until = g.room.turnNumber + (g.room.turn === p.id ? 1 : 2);
  }
  // Cards attached from a different zone bypass the normal play dialog.
  // Resolve their selections through the same server-owned prompt queue.
  if (def.chooseColor && !state.color) {
    g.prompt(p,c.name,[colors],false,v => {
      if (v && attached()) state.color = v.color;
    });
  }
  if ((def.copyColor && !state.color) || (def.mirror && !state.mirror)) {
    const other = g.fieldChoice(p,'otherId','写す元の虫',x => x !== u);
    g.prompt(p,c.name,[other],false,v => {
      const source = v && g.unit(p,v.otherId);
      if (!source || !attached()) return;
      if (def.copyColor) state.color = source.color;
      else {
        state.mirror = source;
        state.color = g.card(source.card_id).color;
        u.copyId = source.card_id;
      }
    });
  }
  if (def.copyBuff && !state.copy) {
    const copy = copyOptions(g,p);
    copy.options = copy.options.filter(o => o.value !== u.instanceId+'#'+index);
    g.prompt(p,c.name,[copy],false,v => {
      if (!v || !attached()) return;
      const [host,slot] = v.copy.split('#');
      if (g.unit(p,host)?.equipment[Number(slot)]) Object.assign(state,copyBonus(g,p,v.copy));
    });
  }
  if (def.chain && p.discard.includes(id)) {
    g.prompt(p,c.name+'をもう1枚つけますか？',[],true,v => {
      const i = p.discard.indexOf(id);
      if (v && i >= 0 && attached() && eligible(g,p,u,c)) {
        p.discard.splice(i,1);
        g.attach(p,u,id);
      }
    });
  }
  if (def.hideEnemy && state.paid) {
    const target = g.fieldChoice(opponent,'targetId','裏向きにする相手の虫');
    g.prompt(p,c.name,[target],false,v => {
      const enemy = v && g.unit(opponent,v.targetId);
      if (enemy && attached()) state.hidden = g.mod(enemy,{hidden:1},Infinity);
    });
  }
  function offerDamage(name, amount) {
    const target = g.fieldChoice(opponent,'targetId','ダメージを与える虫');
    g.prompt(p,name+'（'+amount+'ダメージ）',[target],true,v => {
      const enemy = v && g.unit(opponent,v.targetId);
      if (!enemy || !g.units(opponent).includes(enemy)) return;
      const damage = g.damage(opponent,enemy,amount,{owner:p,source:name===c.name?'equipment':'skill'});
      g.log(name+'で'+hostCard(g,enemy).name+'に'+damage+'ダメージ');
    });
  }
  if (def.damage) offerDamage(c.name,def.damage);
  if (g.has(u,'デビルフェイス')) offerDamage('デビルフェイス',300);
  if (g.has(u,'デビルストライプ')) offerDamage('デビルストライプ',200);
}

function detachWhere(g,p,test) {
  for (const host of [...p.field]) {
    for (const {state} of snapshot(g,host).reverse()) {
      const index = records(host).indexOf(state);
      if (index >= 0 && test(state)) g.detach(p,host,index);
    }
  }
}

function onDetach(g,p,u,id,zone,index) {
  const [state] = records(u).splice(index,1);
  if (state?.hidden) state.hidden.until = -1;
  if (state?.mirror) {
    const active = records(u).filter(item => item?.mirror).at(-1);
    if (active) u.copyId = active.mirror.card_id;
    else delete u.copyId;
  }
  if (zone !== 'discard' || !state) return;
  detachWhere(g,p,item => item.copy === state);
  if (rule(g.card(id))?.linked) {
    for (const linked of state.linked || []) {
      if (member(p,linked)) g.destroy(p,linked,{source:'equipment',owner:p});
    }
  }
}

// Move the card out of the discard pile only after its optional trigger
// resolves. Another replacement effect may already have moved that copy.
function recover(g,p,id,mode,physical) {
  const name = g.card(id).name;
  function move(zone) {
    const index = p.discard.lastIndexOf(id);
    if (index < 0) return false;
    p.discard.splice(index,1);
    p[zone].push(id);
    return true;
  }
  switch(mode) {
    case 'always':
      if (physical) move('hand');
      break;
    case 'attack':
      if (physical) g.prompt(p,name+'を手札に戻しますか？',[],true,v => { if (v) move('hand'); });
      break;
    case 'feed': {
      const flip = g.zoneChoice(p,'feed','feedId','裏返すエサ');
      g.prompt(p,name+'を手札に戻しますか？',[flip],true,v => {
        if (!v || !p.feed[v.feedId] || p.feed[v.feedId].startsWith('!')) return;
        if (move('hand')) g.flip(p,'feed',Number(v.feedId));
      });
      break;
    }
    case 'supply':
      g.prompt(p,name+'をエサ場に置きますか？',[],true,v => { if (v) move('feed'); });
      break;
    case 'draw':
      if (physical) g.prompt(p,name+'を山札の下に置いて1枚引きますか？',[],true,v => {
        if (v && move('deck')) g.draw(p);
      });
      break;
  }
}

function onLeave(g,p,u,ctx={}) {
  const items = snapshot(g,u);
  const physical = ctx.destroyed && ctx.source === 'attack';
  while (u.equipment.length) g.detach(p,u,u.equipment.length-1);
  detachWhere(g,p,state => state.mirror === u);
  if (!ctx.destroyed) return;
  for (const {def,id} of items) {
    if (def.recover) recover(g,p,id,def.recover,physical);
    if (def.retaliate && physical && ctx.attacker && member(g.other(p),ctx.attacker)) {
      g.destroy(g.other(p),ctx.attacker,{source:'equipment',owner:p});
    }
  }
}

function endTurn(g,p,u) {
  for (const {def,state} of snapshot(g,u).reverse()) {
    if (!def.expires || state.until !== g.room.turnNumber || !member(p,u)) continue;
    if (def.noAttack) g.detach(p,u,records(u).indexOf(state));
    else g.destroy(p,u,{source:'equipment',owner:p});
  }
}

// Called only for a targeted enemy spell after costs and counters resolve.
function defend(g,p,u,proceed) {
  if (!u?.equipment.some(id => g.card(id).name.includes('甲冑'))) return false;
  const choice = g.zoneChoice(p,'feed','feedId','裏向きにするエサ',c => c.card_no_all === 553);
  if (!choice.options.length) return false;
  g.prompt(p,hostCard(g,u).name+'を術から守りますか？',[choice],true,v => {
    const id = v && p.feed[v.feedId];
    const immune = !!id && !id.startsWith('!') && g.card(id).card_no_all === 553 && member(p,u);
    if (immune) {
      g.flip(p,'feed',Number(v.feedId));
      g.log(g.card(id).name+'で'+hostCard(g,u).name+'を守った');
    }
    proceed(immune);
  });
  return true;
}

module.exports = {plan, rule, eligible, modifiers, flags, onAttach, onDetach, onLeave, endTurn, defend};
