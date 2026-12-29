'use strict';

const spells = require('./battle-spells');
const {lookAhead} = require('./battle-ai-search');
const equipment = require('./battle-equipment');

// The default deck uses card_no_all, the catalog's numbering across packs.
// A player-supplied deck is shuffled and dealt by the same server path.
const deck = [
  28, 66, 96, 22, 55, 85, 14, 37, 107, 124,
  28, 66, 96, 26, 37, 83, 36, 72, 108, 124
];
const weakness = {赤:'緑', 緑:'青', 青:'赤'};
const damage = (color, power, target) => power * (weakness[color] === target.color ? 2 : 1);
const strength = u => Math.max(0,...u.skills.filter(s=>!s.used).map(s=>s.damage));
const threat = u => strength(u) + u.hp / 2;
const power = c => Math.max(c?.skill1_damage || 0,c?.skill2_damage || 0);
const passive = (c,name) => [c.skill1_name,c.skill2_name].includes('＜'+name+'＞');
const unit = (p,id) => p.field.find(u=>u.instanceId===id);
const bestOf = (items,score) => items.reduce((a,b)=>!a || score(b)>score(a) ? b : a,null);
const targets = effect => effect.choices.find(ch=>ch.key==='targetId')?.options;

function createAiDeck(cards) {
  const ids = new Map([...cards.values()].map(c=>[c.card_no_all,c.card_id]));
  return deck.map(n=>ids.get(n));
}

// Preserve a playable insect, especially one that counters the opposing color.
function keepValue(c, me, enemy) {
  const energy = me.feed.length + 1;
  const value = me.hand.some(x=>x!==c && x.card_id===c.card_id) ? -1 : 0;
  if (c.kind!=='insect') return value + (c.error ? 1 : 3);
  if (c.playCost>energy) return value + 4 - (c.playCost-energy);
  return value + 6 + (power(c)+c.hp/2)/2000 + Number(enemy.field.some(u=>weakness[c.color]===u.color));
}

// Fill extra choices using only the engine's option lists. For a play from
// hand, the indices refer to the hand AFTER removing that particular copy.
function selectOptions(effect, me, enemy, target, attacker) {
  const out = {};
  const name = effect.name || effect.title;
  const hand = effect.handIndex==null ? me.hand : me.hand.filter((_,i)=>i!==effect.handIndex);
  const budget = me.energy - (effect.playCost || 0);
  let flips = name==='供物の封印' ? Math.ceil((target?.hp || 0)/200) : Math.max(0,-budget);
  for (const {key,label,options,optional} of effect.choices) {
    if (key==='targetId' && target) { out[key]=target.instanceId; continue; }
    if (optional) {
      if (/^(flip|feed)\d+$/.test(key)) {
        if (flips<=0) continue;
        flips--;
      } else if (key==='free' || key==='offer' || key==='offer2') {
        if (budget>=0) continue;
      } else if (!/^(selection\d+|赤|青|緑|無|color|feedIndex)$/.test(key)) continue;
    }
    const candidates = options.filter(({value:v})=>{
      if (key==='partner') return v!==out.host;
      if (key==='offer2') return v!==out.offer;
      if (key==='secondTargetId' || key==='otherId') {
        if (v===out.targetId) return false;
        if (name==='テナガ無双' && unit(enemy,v)?.color!==target?.color) return false;
      }
      if (key==='item' && name==='ヒメカブト投げ') return v.startsWith(out.targetId+':');
      if (key==='gear' && name==='螻蛄の七芸' && target) return !v.startsWith(target.instanceId+'|');
      if (key==='spend') return Number(v)<=budget;
      if (key==='index' && name==='宿命の影写し') return me.feed[v]?.cost<=budget;
      if (key.startsWith('selection') && out.selection0!=null) {
        if (Object.values(out).includes(v)) return false;
        if (name==='瀬戸際の虫時雨' && me.feed[v]?.color!==me.feed[out.selection0]?.color) return false;
        if (name==='剣舞天翔の刹那' && v.split('|').some((part,i)=>part===out.selection0.split('|')[i])) return false;
      }
      return true;
    });
    const pick = bestOf(candidates,({value:v})=>{
      if (key==='spend') return Math.min(Number(v), Math.ceil((target?.hp || 0)/300));
      if (key==='color') return name==='虹色光沢' ? Number(v===weakness[attacker?.color])
        : enemy.field.filter(x=>weakness[v]===x.color).length;
      const other = unit(enemy,v), own = unit(me,v);
      if (other) return threat(other);
      if (own) return label.includes('破壊') ? -threat(own) : threat(own);
      if (label.startsWith('捨てる手札') && hand[v]) return -keepValue(hand[v],me,enemy);
      if (label.includes('手札から') && hand[v]) return power(hand[v]);
      if (key==='host'||key==='partner'||label==='捨て札') return power(me.discard[v]);
      if (label.includes('エサ場')) return power(me.feed[v]);
      return 0;
    });
    if (pick) out[key]=pick.value;
    else if (!optional) return null;
  }
  return out;
}

function attackScore(skill, u, target, values, enemy) {
  if (skill.selfDestruct) return skill.name==='極楽羽化' ? 2200 : 0;
  const sacrifice = values.sacrifice || skill.choices.some(c=>c.key==='feedIndex' && !c.optional);
  const recoil = ['決死の一撃','毒霧爆弾','魅惑の翅'].includes(skill.name);
  const reserve = (skill.once ? 50 : 0) + (sacrifice || recoil ? 200 : 0);
  if (!target) return 10000-reserve;
  const second = unit(enemy,values.secondTargetId);
  const bonus = skill.name==='テナガ無双' && second?.card.name===target.card.name ? 500 : 0;
  const value = t=>{
    const hit = damage(u.color,skill.damage+bonus,t);
    return hit>=t.hp ? 5000 + threat(t) - (hit-t.hp)/10 : 100 + 500*hit/t.hp;
  };
  return value(target)+(second ? value(second) : 0)-reserve;
}

function spellScore(c, target, v, me, enemy, attackers) {
  const name = c.name;
  const hit = spells.hitDamage(name);
  if (hit) {
    // Ordinary damage heals at turn end. Prefer a kill or a reachable follow-up.
    const help = attackers.reduce((n,u)=>n+damage(u.color,strength(u),target),0);
    return target.hp<=hit+help ? 1800+threat(target) : 0;
  }
  if (spells.teamBonus(name) || name==='怒濤の黒山' || name==='金色の顎門') {
    const ready = target ? target.canAttack : attackers.length;
    return ready && enemy.field.length ? 3200 : 0;
  }
  switch (name) {
    case '神楽の烈風': case '水月の激流': case '草薙の劫火': case '蠱毒の祟り': {
      const amount = {'神楽の烈風':1200,'水月の激流':300,'草薙の劫火':Infinity}[name] ?? target.permanent;
      const losses = p=>p.field.filter(u=>u.hp<=amount).reduce((n,u)=>n+threat(u),0);
      return !attackers.length && losses(enemy)>losses(me) ? 1200 : 0;
    }
    case '半死の道連れ': return enemy.field.length>me.field.length ? 1200 : 0;
    case '四柱の間引き': return enemy.handCount>Math.max(4,me.hand.length-1) ? 1200 : 0;
    case '蛹の冬籠り': case '藪蚊の密約': return 0;
    case '息吹の解放': return Number(v.spend)>0 ? 1300 : 0;
    case '供物の封印': return Object.keys(v).length>1 ? 1300 : 0;
    case '封印の怨念': return me.feed.some(c=>c.faceDown) ? 1300 : 0;
    case '玉響の蠢き': case '蜉蝣の閃き': case '冥府の導き': return 1200;
    case '繚乱の足掻き': case '叛逆の蛮勇': return 50;
    case '埋葬虫の野辺送り': return 3600;
    case '蟲封じの蛍袋': return target.statuses.includes('次のターン攻撃不可') ? 0 : 700+threat(target);
    case '捨て身の兜投げ': return target ? 1500 : 0;
    case '神木の息吹': return 3000;
    case '蟲術の息吹': case '土蜘蛛の地固め': case '花蝶の幻舞': return 3500;
    default: return 900+(target ? threat(target)/4 : 0);
  }
}

function playScore(c, values, target, me, enemy, attackers) {
  if (c.kind==='insect') {
    if (passive(c,'供物') && !me.hand.some(x=>x!==c && x.kind==='insect')) return 0;
    if (passive(c,'狂暴化') && !me.feed.some(x=>!x.faceDown)) return 0;
    const canDefeat = enemy.field.some(x=>damage(c.color,power(c),x)>=x.hp);
    return 1300 + power(c) + c.hp/2 + (canDefeat ? 900 : 0);
  }
  if (c.kind==='spell') return spellScore(c,target,values,me,enemy,attackers);
  const rule = equipment.rule(c);
  if (rule.from) return 2000;
  const bonus = rule.attack || 0;
  const setup = bonus && target.canAttack &&
      enemy.field.some(x=>damage(target.color,strength(target)+bonus,x)>=x.hp);
  return (setup ? 3500 : 700) + threat(target)/4;
}

// Generate the same choices for all levels, including simulated positions.
// Stable sorting preserves the normal policy's original tie-breaking order.
function rankedMoves(state, excluded=new Set()) {
  if (state.status!=='playing' || state.paused || state.waitingForChoice) return [];
  const {you:me, opponent:enemy, prompt} = state;
  const moves = [], seen = new Set(excluded);
  const offer = (score, msg) => {
    const key = JSON.stringify(msg);
    if (Number.isFinite(score) && !seen.has(key)) {
      seen.add(key);
      moves.push({score,msg});
    }
  };
  const ranked = () => moves.sort((a,b)=>b.score-a.score);
  if (prompt) {
    if (!prompt.optional || !/^(血の取引|霊体)/.test(prompt.title)) {
      const values = selectOptions(prompt,me,enemy);
      if (values) offer(1,{action:'resolveChoice',promptId:prompt.id,...values});
    }
    if (prompt.optional) offer(0,{action:'resolveChoice',promptId:prompt.id,skip:true});
    return ranked();
  }
  if (state.turn!==me.id) return [];
  if (me.phase==='set') {
    // Expensive decks need six or more feed. Keep the final card for next turn.
    const limit = Math.max(5, ...me.hand.map(c=>c.playCost),
      me.discard.some(c=>passive(c,'奈落復活')) ? 6 : 0,
      me.field.some(u=>passive(u.card,'巨大昆虫') || passive(u.card,'巨大甲虫')) ? 8 : 0);
    if (!me.hasSetFeed && me.hand.length>1 && me.feed.length<limit) {
      for (const c of me.hand) offer(-keepValue(c,me,enemy),{action:'setFeed',cardId:c.card_id});
    }
    offer(-100,{action:'startMain'});
    return ranked();
  }
  offer(0,{action:'endTurn'});
  const attackers = me.field.filter(u=>u.canAttack);
  for (const u of attackers) {
    for (const s of u.skills) {
      if (!s.supported || s.error || s.used) continue;
      for (const opt of targets(s) || [null]) {
        const target = opt && unit(enemy,opt.value);
        const values = selectOptions(s,me,enemy,target,u);
        if (values) offer(attackScore(s,u,target,values,enemy),
          {action:'attack',attackerId:u.instanceId,skillIndex:s.index,...values});
      }
    }
  }
  if (me.energy>=6 && me.canRevive) {
    me.discard.forEach((c,index)=>{
      if (passive(c,'奈落復活')) offer(2800,{action:'revive',index});
    });
  }
  for (const c of me.hand) {
    if (!c.supported || c.error || (!c.variableCost && c.playCost>me.energy)) continue;
    for (const opt of targets(c) || [null]) {
      const target = opt && (unit(me,opt.value) || unit(enemy,opt.value));
      const values = selectOptions(c,me,enemy,target);
      if (!values) continue;
      // The view shows the pre-selection cost. Account for the chosen
      // payment here, leaving final validation to the server.
      if (c.playCost>me.energy && !values.offer && !values.free) {
        let cost = c.playCost - Object.keys(values).filter(key=>key.startsWith('flip')).length;
        if (target && c.kind==='equipment') {
          if (passive(target.card,'極美蝶')) cost-=4;
          if (passive(target.card,'偉大な力') || passive(target.card,'金色甲殻')) cost--;
        }
        if (cost>me.energy) continue;
      }
      offer(playScore(c,values,target,me,enemy,attackers),
        {action:'playCard',cardId:c.card_id,handIndex:c.handIndex,...values});
    }
  }
  return ranked();
}

// Only the next move is submitted. Recompute after every real effect or draw.
function chooseAiAction(state, cards, excluded=new Set(), random=Math.random) {
  const moves = rankedMoves(state,excluded);
  const first = moves[0]?.msg ?? null;
  if (moves.length<2 || state.prompt) return first;
  if (state.aiDifficulty==='easy') {
    // Occasionally make a weaker play. Don't pass on purpose or skip a prompt.
    const alternatives = moves.slice(1).filter(({score,msg}) =>
      msg.action==='setFeed' || score>0).slice(0,3);
    if (alternatives.length && random()<0.35) {
      return alternatives[Math.floor(random()*alternatives.length)].msg;
    }
  }
  if (state.aiDifficulty==='hard') {
    // A preview can't reproduce every special effect. If it fails, still
    // submit the normal move to the live engine for full validation.
    try { return lookAhead(state,cards,moves,rankedMoves); }
    catch (error) { console.warn('[ai] preview failed',error); }
  }
  return first;
}

module.exports = {createAiDeck,chooseAiAction};
