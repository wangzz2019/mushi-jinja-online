'use strict';

// Catalog numbers, in the same numbering as card_no_all. The server shuffles
// this deck and deals its hand and territory exactly as for a human player.
const JAWS = 107, CLOAK = 108, BLAST = 124;
const deck = [
  28, 66, 96, 22, 55, 85, 14, 37, JAWS, BLAST,
  28, 66, 96, 26, 37, 83, 36, 72, CLOAK, BLAST
];
const weakness = {赤:'緑', 緑:'青', 青:'赤'};
const damage = (color, power, target) => power * (weakness[color] === target.color ? 2 : 1);
const strength = u => Math.max(0,...u.skills.filter(s=>!s.used).map(s=>s.damage));
const threat = u => strength(u) + u.hp / 2;
const targets = effect => effect.choices.find(c=>c.key==='targetId')?.options;

function createAiDeck(cards) {
  const ids = new Map([...cards.values()].map(c=>[c.card_no_all,c.card_id]));
  return deck.map(n=>ids.get(n));
}

// A territory reaction or a forced discard can belong to the AI during
// the other player's turn. Only choose among the visible options provided.
function answer(prompt, me, enemy) {
  const msg = {action:'resolveChoice',promptId:prompt.id};
  if (prompt.optional && /^(血の取引|霊体)/.test(prompt.title)) return {...msg,skip:true};
  for (const ch of prompt.choices) {
    if (ch.optional) continue;
    const score = o => {
      const unit = enemy.field.find(u=>u.instanceId===o.value);
      if (unit) return threat(unit);
      const own = me.field.find(u=>u.instanceId===o.value);
      if (own) return ch.label.includes('破壊') ? -threat(own) : own.hp;
      if (ch.label==='捨てる手札' && me.hand[o.value]) return -keepValue(me.hand[o.value],me,enemy);
      return 0;
    };
    const best = ch.options.reduce((a,b)=>score(b)>score(a) ? b : a);
    msg[ch.key] = best.value;
  }
  return msg;
}

// Keep a playable insect, especially one that counters the opposing color.
// Extra copies and cards several turns away from being playable make good feed.
function keepValue(c, me, enemy) {
  const energy = me.feed.length + 1;
  const value = me.hand.some(x=>x!==c && x.card_id===c.card_id) ? -1 : 0;
  if (c.kind!=='insect') return value + (c.error ? 1 : 3);
  if (c.playCost>energy) return value + 4 - (c.playCost-energy);
  return value + 6 + Number(enemy.field.some(u=>weakness[c.color]===u.color));
}

// Select one move, then re-evaluate after the engine resolves it. In particular,
// a hit may draw a new defender, change legal targets or end the game.
function chooseAiAction(state, cards, excluded=new Set()) {
  if (state.status!=='playing' || state.paused || state.waitingForChoice) return null;
  const {you:me, opponent:enemy, prompt} = state;
  let best = null, bestScore = -Infinity;
  const offer = (score, msg) => {
    if (score>bestScore && !excluded.has(JSON.stringify(msg))) {
      best = msg;
      bestScore = score;
    }
  };
  if (prompt) {
    offer(1,answer(prompt,me,enemy));
    if (prompt.optional) offer(0,{action:'resolveChoice',promptId:prompt.id,skip:true});
    return best;
  }
  if (state.turn!==me.id) return null;
  if (me.phase==='set') {
    // The most expensive insect costs five. Save the last playable card.
    if (!me.hasSetFeed && me.hand.length>1 && me.feed.length<5) {
      for (const c of me.hand) offer(-keepValue(c,me,enemy),{action:'setFeed',cardId:c.card_id});
    }
    offer(-100,{action:'startMain'});
    return best;
  }
  offer(0,{action:'endTurn'});
  const attackers = me.field.filter(u=>u.canAttack);
  for (const u of attackers) {
    for (const s of u.skills) {
      if (!s.supported || s.error || s.used || s.selfDestruct) continue;
      const msg = {action:'attack',attackerId:u.instanceId,skillIndex:s.index};
      const options = targets(s);
      // Save one-use attacks for targets which require the extra power.
      const reserve = s.once ? 50 : 0;
      if (!options) offer(10000-reserve,msg);
      else for (const {value} of options) {
        const target = enemy.field.find(x=>x.instanceId===value);
        const hit = damage(u.color,s.damage,target);
        const score = hit>=target.hp ? 5000 + threat(target) - reserve - (hit-target.hp)/10 :
          100 + 500*hit/target.hp - reserve;
        offer(score,{...msg,targetId:value});
      }
    }
  }
  for (const c of me.hand) {
    if (!c.supported || c.error || c.playCost>me.energy) continue;
    const msg = {action:'playCard',cardId:c.card_id,handIndex:c.handIndex};
    if (c.kind==='insect') {
      const printed = cards.get(c.card_id);
      const power = Math.max(printed.skill1_damage,printed.skill2_damage || 0);
      const canDefeat = enemy.field.some(x=>damage(c.color,power,x)>=x.hp);
      offer(1300 + power + c.hp/2 + (canDefeat ? 900 : 0),msg);
    } else if (c.card_no_all===BLAST) {
      for (const {value} of targets(c)) {
        const target = enemy.field.find(x=>x.instanceId===value);
        // Damage heals at turn end. Only spend the spell if a follow-up
        // from the current board can finish the job.
        const help = attackers.reduce((n,u)=>n+damage(u.color,strength(u),target),0);
        if (target.hp<=600+help) offer(1800+threat(target),{...msg,targetId:value});
      }
    } else if (c.card_no_all===JAWS || c.card_no_all===CLOAK) {
      for (const {value} of targets(c)) {
        const u = me.field.find(x=>x.instanceId===value);
        const setup = c.card_no_all===JAWS && u.canAttack &&
          enemy.field.some(x=>damage(u.color,strength(u)+300,x)>=x.hp);
        offer((setup ? 3500 : 700) + threat(u)/4,{...msg,targetId:value});
      }
    }
  }
  return best;
}

module.exports = {createAiDeck,chooseAiAction};
