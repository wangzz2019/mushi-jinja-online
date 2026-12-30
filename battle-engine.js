'use strict';

const spells = require('./battle-spells');
const equipment = require('./battle-equipment');
const skills = require('./battle-skills');
const passives = require('./battle-passives');
const reactions = require('./battle-reactions');

const weakness = {赤:'緑', 緑:'青', 青:'赤'};
const bare = id => String(id).replace(/^[!+]/,'');
const kind = c => c.card_type === '虫' ? 'insect' : c.color === '強化' ? 'equipment' : 'spell';
const rawSkills = c => [1,2].filter(i => c['skill'+i+'_name']).map(index => ({
  index, name: c['skill'+index+'_name'], damage: Number(c['skill'+index+'_damage']) || 0,
  text: c['skill'+index+'_text'] || ''
}));
const passive = s => /^[＜<]/.test(s.name);
const printed = (c, name) => c.skill1_name==='＜'+name+'＞' || c.skill2_name==='＜'+name+'＞';
const active = (entry, turn) => entry.from <= turn && entry.until >= turn;
const unavailable = choices => choices?.some(c => !c.optional && !c.options.length);
const option = (value, label) => ({value:String(value), label});

// Validate against freshly generated options. Never use an index, cost or
// card supplied by a client before checking it against the current board.
function selections(choices = [], msg) {
  const values = Object.create(null);
  for (const {key,label,optional,options} of choices) {
    const v=msg[key];
    if(optional && (v == null || v === '')) continue;
    if((typeof v !== 'string' && typeof v !== 'number') ||
       !options.some(o => String(o.value) === String(v))) return {error:label+'を選択してください'};
    values[key]=String(v);
  }
  return {values};
}

function createEngine(room, cards, log, serial=0) {
  let prompts=[], ending=false;
  // Effects that refer to the result of another effect must see the board
  // after all of its reactions, including any additional prompts they open.
  const deferred=[];
  const afterResponses=fn=>deferred.push(fn);
  const players=room.players;
  const territoryDraws=players.map(()=>0);
  const card=id => cards.get(bare(id));
  const other=p => players[1-p.id];
  const owner=u => players[u.ownerId];
  const creature=u => card(u.copyId||u.card_id);
  const equipped=(u,name) => u.equipment.some(id => card(id).name===name);
  const unit=(p,id) => p.field.find(u => u.instanceId===id);
  const value=(obj,key) => (obj?.mods || []).reduce((sum,m) => {
    if(!active(m,room.turnNumber) || !m[key]) return sum;
    if(m.requiresUnit && !players.some(p=>unit(p,m.requiresUnit))) return sum;
    return typeof m[key]==='string' ? m[key] : sum+Number(m[key]);
  },0);
  function mod(obj, fields, until=room.turnNumber, from=room.turnNumber) {
    const m={...fields,until,from};
    if(g.spell && obj.ownerId!=null && (m.hp || m.attack) && has(obj,'初ガツオ') && !obj.firstModifier) {
      if(m.hp) m.hp*=2;
      if(m.attack) m.attack*=2;
      obj.firstModifier=true;
    }
    (obj.mods??=[]).push(m);
    return m;
  }
  function consume(obj,key) {
    for (const m of obj.mods||[]) if(active(m,room.turnNumber)) delete m[key];
  }
  const units=p => p.field.filter(u => !value(u,'hidden'));
  const all=() => players.flatMap(units);
  const flags=u => equipment.flags(g,owner(u),u);
  const suppressed=u => u.noSkills || u.noPassive || value(u,'noPassive') ||
    value(owner(u),'noPassive') || equipped(u,'武勇の面頬') ||
    units(owner(u)).some(x => equipped(x,'武勇の刻印'));
  function has(u,name) {
    if(!printed(creature(u),name) || suppressed(u)) return false;
    if(name==='くちなし') return true;
    if(name==='王様' && owner(u).feed.some(id=>!id.startsWith('!') && printed(card(id),'皇帝'))) return false;
    return !all().some(x => printed(creature(x),'くちなし') && !suppressed(x));
  }
  const any=name => all().some(u => has(u,name));
  const canRevive=() => !any('地獄の番人') && !all().some(u => flags(u).noRevive);
  const canAttach=(p,u,id) => !!u && equipment.eligible(g,p,u,card(id));
  const fieldChoice=(p,key='targetId',label='対象',filter=()=>true,optional=false) => ({
    key,label,optional,options:units(p).filter(filter).map(u =>
      option(u.instanceId,creature(u).name+' #'+u.instanceId+' ・ HP '+u.hp))
  });
  // Keep the authoritative selection value independent of the visible card preview.
  function cardOption(value,label,p,zone,id,u) {
    const result=option(value,label);
    if(id.startsWith('!') || !['hand','discard','feed','equipment'].includes(zone)) return result;
    if(u) result.unitId=u.instanceId;
    return {...result,cardId:bare(id),zone,ownerId:p.id};
  }
  const zoneChoice=(p,zone,key,label,filter=()=>true,optional=false) => ({
    key,label,optional,options:p[zone].flatMap((id,i) => id.startsWith('!') || !filter(card(id),i) ?
      [] : [cardOption(i,(i+1)+' ・ '+card(id).name,p,zone,id)])
  });
  function flip(p,zone,index) {
    const id=p[zone][index];
    if(id) p[zone][index]=id.startsWith('!') ? bare(id) : '!'+id;
  }
  function prompt(p,title,choices,optional,run) {
    if(room.status!=='playing' || unavailable(choices)) return;
    prompts.push({id:String(++serial),playerId:p.id,title,choices,optional,run});
  }
  function resolve(p,msg) {
    const q=prompts[0];
    if(!q || q.playerId!==p.id || q.id!==msg.promptId) return '選択の順番を確認してください';
    const skip=q.optional && msg.skip===true;
    const {values,error}=skip ? {values:null} : selections(q.choices,msg);
    if(error) return error;
    prompts.shift();
    q.run(values);
  }
  // A disconnected or idle client must not be able to leave mandatory
  // effects pending across turns. Optional choices are always declined.
  function expireChoices() {
    let remaining=100;
    while(prompts.length && room.status==='playing' && remaining-->0) {
      const q=prompts.shift();
      const fallback=Object.create(null), seen=new Set();
      for(const ch of q.choices) {
        if(ch.optional) continue;
        const o=ch.options.find(x => !seen.has(x.value)) || ch.options[0];
        if(o) { fallback[ch.key]=o.value; seen.add(o.value); }
      }
      q.run(q.optional ? null : fallback);
      settle();
    }
    prompts=[];
    deferred.length=0;
  }
  function refresh() {
    for(const u of all()) {
      const p=owner(u), c=creature(u);
      let hp=c.hp, attack=0, color=c.color;
      for(const [slot,id] of u.equipment.entries()) {
        const bonus=equipment.modifiers(g,p,u,card(id),slot)||{};
        hp+=bonus.hp||0;
        attack+=bonus.attack||0;
        color=bonus.color||color;
      }
      u.maxHp=hp+value(u,'hp');
      u.attackBonus=attack+value(u,'attack');
      u.color=value(u,'color')||color;
    }
    for(const u of all()) {
      const bonus=passives.modifiers(g,owner(u),u);
      u.maxHp+=bonus.hp;
      u.attackBonus+=bonus.attack;
      u.hp=u.maxHp-u.damage-u.permanent;
    }
  }
  function settle() {
    // A modifier expiring can reduce another insect's HP to 0. Always
    // settle these changes before deriving the next set of choices.
    for(let i=0;i<100;i++) {
      refresh();
      if(room.status!=='playing') break;
      const dead=all().find(u=>u.hp<=0 && !u.spiritPending);
      if(dead) destroy(owner(dead),dead,{source:'rule'});
      else if(!prompts.length && deferred.length) deferred.shift()();
      else break;
    }
  }
  function summon(p,id,opts={}) {
    const c=card(id);
    if(!c || kind(c)!=='insect') throw new Error('Invalid summoned card');
    const u={
      instanceId:'U'+(++serial),card_id:c.card_id,ownerId:p.id,equipment:[],mods:[],
      originalOwnerId:opts.originalOwnerId ?? p.id,
      hp:c.hp,maxHp:c.hp,damage:0,permanent:0,attacks:0,turnAttacks:0,used:[],entered:room.turnNumber,
      color:c.color,attackBonus:0,noSkills:!!opts.noSkills,noPassive:!!opts.noPassive,
      destroyAtEnd:opts.destroyAtEnd,hideAtEnd:opts.hideAtEnd
    };
    const noHaste=opts.source==='spell' && (any('奇怪な両腕') || units(other(p)).some(x=>flags(x).noSpellHaste));
    if(opts.noAttack || noHaste) mod(u,{noAttack:1});
    p.field.push(u);
    refresh();
    reactions.enter(g,p,u,opts);
    refresh();
    return u;
  }
  function attach(p,u,id,opts={}) {
    u.equipment.push(id);
    if(opts.destroyAtEnd) (u.endEquipment??=[]).push(u.equipment.length-1);
    refresh();
    equipment.onAttach(g,p,u,id);
    refresh();
  }
  function detach(p,u,index,zone='discard') {
    if(!u || index<0 || index>=u.equipment.length) return;
    const id=u.equipment.splice(index,1)[0];
    if(u.endEquipment) u.endEquipment=u.endEquipment
      .filter(slot=>slot!==index).map(slot=>slot>index ? slot-1 : slot);
    if(zone) p[zone].push(id);
    equipment.onDetach(g,p,u,id,zone,index);
    refresh();
    return id;
  }
  function leave(p,u,zone='discard',faceDown=false,ctx={}) {
    const i=p.field.indexOf(u);
    if(i<0) return false;
    p.field.splice(i,1);
    // 操り針 changes control, but the physical card returns to its owner's zone.
    if(zone) players[u.originalOwnerId ?? p.id][zone].push((faceDown?'!':'')+u.card_id);
    equipment.onLeave(g,p,u,ctx);
    refresh();
    return true;
  }
  function spellTargets(p,source) {
    const targets=units(p).filter(u=>!value(u,'noSpellTarget') && !(p!==source && value(u,'spellImmune')) &&
      !has(u,'ケンタウルス') && (p===source || !has(u,'泡のまもり')) && !has(u,'魔よけの鈴') &&
      !(has(u,'スケスケの翅') && u.equipment.length));
    if(p===source) return targets;
    const forced=targets.filter(u=>flags(u).spellTaunt || has(u,'威嚇の面'));
    return forced.length ? forced : targets;
  }
  function protectedFromSpell(p,u,ctx) {
    if(ctx.source!=='spell' || p===ctx.owner) return false;
    if(flags(u).noEnemySpellDamage) return true;
    if(u.equipment.some(id=>card(id).name.includes('甲冑')) &&
      p.feed.some(id=>!id.startsWith('!') && card(id).name==='花潜の甲冑')) return true;
    return room.turnNumber===u.entered+1 && (has(u,'メガ装甲') ||
      (has(u,'潜水') && passives.feeds(g,p,'青')>=2));
  }
  const mayDrawTerritory=p=>!units(p).some(u=>flags(u).blockTerritory) && !value(p,'noTerritory');
  function destroy(p,u,ctx={}) {
    if(!p.field.includes(u) || protectedFromSpell(p,u,ctx)) return false;
    if(ctx.source==='attack' && !ctx.spiritResolved && has(u,'霊体') &&
       p.territory.length>=2 && mayDrawTerritory(p) && !value(u,'noDeathSkill')) {
      u.spiritPending=true;
      ctx.pending=true;
      prompt(p,'霊体で縄張りを2枚引き、破壊を防ぎますか？',[],true,v=>{
        u.spiritPending=false;
        ctx.pending=false;
        if(v && p.field.includes(u) && p.territory.length>=2 && mayDrawTerritory(p)) {
          u.damage=0;u.permanent=0;
          territory(p,ctx);territory(p,ctx);
        } else {
          ctx.spiritResolved=true;
          destroy(p,u,ctx);
        }
        ctx.resume?.();
      });
      return false;
    }
    const armor=u.equipment.findIndex(id=>card(id).name==='空蝉の皮鎧');
    if(armor>=0) {
      u.damage=0; u.permanent=0;
      detach(p,u,armor);
      log(creature(u).name+' は空蝉の皮鎧で回復');
      return false;
    }
    const onLeave=reactions.death(g,p,u,ctx);
    const zone=onLeave.zone || 'discard';
    leave(p,u,zone,onLeave.faceDown || (u.buried && zone==='discard'),{...ctx,destroyed:true});
    log(creature(u).name+' が破壊された');
    onLeave.run?.();
    if(ctx.source==='attack') ctx.destroyed=true;
    return true;
  }
  function damage(p,u,amount,ctx={}) {
    if(!p.field.includes(u) || protectedFromSpell(p,u,ctx)) return 0;
    let hit=Math.max(0,amount);
    const physical=ctx.source==='attack', spell=ctx.source==='spell';
    if(spell && has(u,'耐性') && ctx.repeatedSpell) return 0;
    if(physical && has(u,'毒の体') && ctx.skill?.name.includes('毒')) hit=0;
    if((flags(u).preventFirstDamage || has(u,'不死蝶の舞')) && u.lastDamage!==room.turnNumber) hit=0;
    if(value(u,'shield')) { hit=0; consume(u,'shield'); }
    if(physical && value(u,'attackShield')) {hit=0;consume(u,'attackShield');}
    if(spell && value(u,'spellShield')) {hit=0;consume(u,'spellShield');}
    if(physical && equipped(u,'蚰蜒の足切り')) {
      hit=0;
      detach(p,u,u.equipment.findIndex(id=>card(id).name==='蚰蜒の足切り'));
    }
    u.lastDamage=room.turnNumber;
    u[ctx.permanent?'permanent':'damage']+=hit;
    u.hp-=hit;
    if(u.hp<=0 || (u.poisoned && hit>0) || ctx.forceKill || (physical && value(u,'fragile'))) {
      u.poisoned=false;
      destroy(p,u,ctx);
    }
    return hit;
  }
  function draw(p) {
    if(!p.deck.length) return;
    const id=bare(p.deck.shift());
    p.hand.push(id);
    return id;
  }
  function territory(p,ctx={}) {
    if(!p.territory.length || !mayDrawTerritory(p)) return false;
    const wall=p.territory.findIndex(id=>id.startsWith('+'));
    const id=p.territory.splice(wall<0 ? -1 : wall,1)[0];
    if(!p.territory.length) consume(p,'grasshopperJump');
    if(wall>=0) {p.discard.push(bare(id));return true;}
    p.hand.push(id);
    // Count the draw even when a reaction immediately moves the card again.
    territoryDraws[p.id]++;
    ctx.allowJump=ctx.allowJump!==false && !value(p,'blockJump');
    reactions.territory(g,p,id,ctx);
    return true;
  }

  function equipmentDiscount(p,c) {
    const armor=c.name.includes('甲冑') ? p.feed.filter(id=>!id.startsWith('!') && card(id).name==='小兜虫の甲冑').length*2 : 0;
    return armor+value(p,'equipmentDiscount');
  }
  function isAdult(p,c) {
    return !c.name.includes('（幼虫）') && p.feed.some(id=>!id.startsWith('!') && card(id).name===c.name+'（幼虫）');
  }
  function playCost(p,c,spec,v) {
    let n=typeof spec.cost==='function' ? spec.cost(v) : spec.cost??c.cost;
    switch(kind(c)) {
      case 'equipment': n-=equipmentDiscount(p,c); break;
      case 'spell':
        n+=value(p,'spellTax')+value(p,'firstSpellTax')-value(p,'spellDiscount');
        if(c.cost<=1) n+=all().filter(u=>has(u,'円綱')).length;
        break;
      case 'insect':
        if(isAdult(p,c)) n-=value(p,'emergeDiscount');
        break;
    }
    return Math.max(0,n);
  }
  function playPlan(p,c) {
    if(kind(c)==='spell') return spells.plan(g,p,c);
    if(kind(c)==='equipment') return equipment.plan(g,p,c);
    return passives.plan(g,p,c);
  }
  function cast(p,c,spec,v,free) {
    const k=kind(c);
    const counter=k==='equipment' ? 'counterEquipment' : k==='spell' ? 'counterSpell' : null;
    let cancelled=false;
    if(!free) {
      const cost=playCost(p,c,spec,v);
      if(!Number.isFinite(cost) || cost>p.energy) return 'コストが足りません';
      p.energy-=cost;
      spec.onPay?.(v);
      if(k==='spell') { consume(p,'spellDiscount'); consume(p,'firstSpellTax'); }
      if(k==='equipment') consume(p,'equipmentDiscount');
      if(k==='insect' && isAdult(p,c)) consume(p,'emergeDiscount');
    }
    // Declare only the selected hand card. A counter leaves it in the hand.
    if(spec.reveal) log(c.name+' の対象を公開：'+card(spec.reveal(v)).name);
    if(counter && value(p,counter)) {consume(p,counter); cancelled=true;}
    if(k==='spell') {
      const enemy=other(p);
      for(const u of units(enemy)) {
        const blocks=has(u,'超神通力') || (c.cost<=1 && has(u,'神通力'));
        if(blocks || has(u,'未熟')) {
          destroy(enemy,u,{source:'skill',owner:enemy});
          if(blocks) cancelled=true;
        }
      }
    }
    log(p.name+' が '+c.name+(cancelled ? ' を使用（打ち消し）' : k==='insect' ? ' を場に出した' : ' を使用'));
    if(cancelled) {p.discard.push(c.card_id);return;}
    const target=k==='spell' && !spec.handlesDefense &&
      (spec.enemyTarget?.(v) || unit(other(p),v.targetId));
    if(target && defend(other(p),target,immune=>{
      if(immune) p.discard.push(c.card_id);
      else apply(p,c,spec,v,free);
    })) return;
    apply(p,c,spec,v,free);
  }
  const defend=(p,u,proceed)=>equipment.defend(g,p,u,proceed);
  function apply(p,c,spec,v,free) {
    const k=kind(c);
    const [prevPaid,prevSpell]=[g.paid,g.spell];
    g.paid=!free;
    g.spell=k==='spell'?c:null;
    try {
      const placed=spec.run(v);
      if(k==='spell' && placed!==true) p.discard.push(c.card_id);
    } finally { g.paid=prevPaid;g.spell=prevSpell; }
  }
  function freePlan(p,id,forcedInstanceId) {
    const spec=playPlan(p,card(id));
    if(forcedInstanceId && spec) {
      const ch=spec.choices?.find(c=>c.key==='targetId');
      if(!ch) return;
      ch.options=ch.options.filter(o=>o.value===forcedInstanceId);
    }
    if(spec && !spec.error && !unavailable(spec.choices)) return spec;
  }
  function canPlayFree(p,i,forcedInstanceId) {
    const id=p.hand.splice(i,1)[0];
    if(!id) return false;
    try { return !!freePlan(p,id,forcedInstanceId); }
    finally { p.hand.splice(i,0,id); }
  }
  function playFree(p,id,forcedInstanceId) {
    if(!id) return;
    const c=card(id),spec=freePlan(p,id,forcedInstanceId);
    if(!spec) {p.hand.push(id);return;}
    const run=v=>{
      if(!v || spec.validate?.(v,0)) {p.hand.push(id);return;}
      cast(p,c,spec,v,true);
    };
    if(spec.choices?.length) prompt(p,c.name,spec.choices,true,run);
    else run({});
  }
  function play(p,msg) {
    const i=msg.handIndex==null ? p.hand.indexOf(msg.cardId) : msg.handIndex;
    if(!Number.isInteger(i) || i<0 || i>=p.hand.length || p.hand[i]!==msg.cardId) return 'そのカードは手札にありません';
    const c=card(msg.cardId);
    if(!c || (msg.action==='summon' && kind(c)!=='insect')) return 'そのカードは使用できません';
    const id=p.hand.splice(i,1)[0];
    const spec=playPlan(p,c);
    let error;
    if(!spec) error='このカードの効果は未対応です';
    else if(spec.error) error=spec.error;
    else {
      const result=selections(spec.choices,msg);
      error=result.error || spec.validate?.(result.values,playCost(p,c,spec,result.values)) || cast(p,c,spec,result.values,false);
    }
    if(error) p.hand.splice(i,0,id);
    return error;
  }

  function attacks(u) {
    const own=rawSkills(creature(u)).filter(s=>!passive(s));
    if(u.noSkills) return own.map(s=>({...s,text:''}));
    if(has(u,'軍隊連携') || has(u,'アリマネ')) {
      for(const x of units(owner(u))) {
        const c=creature(x);
        if(!(has(u,'軍隊連携') ? has(x,'軍隊連携') : c.cost<=2 && /^.*?アリ科/.test(c.description))) continue;
        for(const s of rawSkills(c)) {
          if(passive(s) || own.some(a=>a.name===s.name && a.damage===s.damage)) continue;
          own.push({...s,index:own.length+3});
        }
      }
    }
    return own;
  }
  function attackTargets(p) {
    let allowed=units(p).filter(u=>!(flags(u).dodge || ((has(u,'擬態') || has(u,'トゲ擬態')) && u.entered+1===room.turnNumber)));
    const ordinary=allowed.filter(u=>!has(u,'ベイツ型擬態'));
    if(ordinary.length) allowed=ordinary;
    const forced=allowed.filter(u=>has(u,'鳴く') || has(u,'りんぷん') || flags(u).taunt || value(u,'taunt') ||
      (has(u,'セミ宿り') && units(p).some(x=>/^セミ科/.test(creature(x).description))));
    return forced.length ? forced : allowed;
  }
  function canAttack(p,u,s) {
    if(value(u,'noAttack') || flags(u).noAttack || has(u,'ふわふわ') || has(u,'泡のまもり')) return false;
    if(has(u,'王様') && u.entered===room.turnNumber) return false;
    if((has(u,'新緑の呪縛') && passives.feeds(g,p,'緑')<3) || (has(u,'新緑の呪い') && passives.feeds(g,p,'緑')<2)) return false;
    if(u.attacks>=1+Number(!!flags(u).extraAttack) && u.bonusSkill!==s.index) return false;
    return p.energy>=value(p,'attackTax');
  }
  function attackPlan(p,u,s) {
    const enemy=other(p), allowed=attackTargets(enemy);
    const plan=s.text?skills.plan(g,p,u,s):{};
    if(!plan) return {supported:false,choices:[],error:'この技は未対応です'};
    const blind=!!plan.blind && allowed.length>1;
    const targets=[];
    if(!plan.selfDestruct && (allowed.length || plan.target==='enemy' || plan.secondTarget)) {
      const filter=x=>allowed.includes(x) && (!plan.accepts || plan.accepts(x));
      if(!blind) {
        targets.push(fieldChoice(enemy,'targetId','攻撃する相手の虫',filter));
        if(plan.secondTarget) targets.push(fieldChoice(enemy,'secondTargetId','もう1体の虫',filter));
      }
    }
    const choices=[...targets,...(plan.choices||[])];
    let error=plan.error;
    if(!canAttack(p,u,s)) error='この虫は現在攻撃できません';
    if(plan.once && u.used.includes(s.index)) error='この技は使用済みです';
    if(unavailable(choices) || (plan.secondTarget && allowed.length<2)) error='対象が足りません';
    return {plan,choices,supported:true,error,blind,allowed};
  }
  function attack(p,msg) {
    const enemy=other(p);
    const u=units(p).find(x=>x.instanceId===msg.attackerId) ||
      units(p).find(x=>x.card_id===msg.attackerId);
    if(!u) return '攻撃する虫を選んでください';
    const s=attacks(u).find(x=>msg.skillIndex==null || Number(msg.skillIndex)===x.index);
    if(!s) return '技を選んでください';
    const {plan,choices,error,blind,allowed}=attackPlan(p,u,s);
    if(error) return error;
    const normalized={...msg};
    for(const key of ['targetId','secondTargetId']) {
      if(msg[key] && !choices.some(ch=>ch.key===key)) return '攻撃対象が無効です';
      if(msg[key] && !unit(enemy,msg[key])) normalized[key]=allowed.find(x=>x.card_id===msg[key])?.instanceId;
      if(msg[key] && !normalized[key]) return '攻撃対象が無効です';
    }
    const result=selections(choices,normalized);
    if(result.error) return result.error;
    const v=result.values;
    if(plan.secondTarget && v.targetId===v.secondTargetId) return '別の虫を選んでください';
    const perform=values=>{
      const target=unit(enemy,values.targetId);
      const issue=plan.validate?.(values,target);
      if(issue) return issue;
      p.energy-=value(p,'attackTax');
      // A spell can refund an attack slot without erasing the attack itself.
      u.attacks++;
      u.turnAttacks++;
      if(u.bonusSkill===s.index) delete u.bonusSkill;
      if(plan.once) u.used.push(s.index);
      const proceed=plan.before?.(values,target);
      refresh();
      const outcome={damage:0,destroyed:false,drew:false};
      const finishAttack=()=>{
        if(plan.after) afterResponses(()=>plan.after(values,target,outcome));
      };
      let pendingHits=0;
      if(!plan.selfDestruct && proceed!==false) {
        const extra=plan.bonus?.(values,target)||0;
        const base=typeof plan.damage==='function' ? plan.damage(values,target) : plan.damage??s.damage;
        const power=Math.max(0,base+u.attackBonus+extra);
        const perks=flags(u);
        const ctx={source:'attack',attacker:u,owner:p,skill:s,permanent:plan.permanent,allowJump:!perks.noJump&&!plan.blockJump};
        if(!target) {
          if(!enemy.territory.length) {
            room.status='finished';
            room.winner=p.id;
            log(p.name+' の直接攻撃。勝利！');
          } else {
            outcome.drew=!perks.noTerritoryHit && territory(enemy,ctx);
            log(p.name+' の '+s.name+' で直接攻撃');
          }
        } else {
          const targets=plan.secondTarget?[target,unit(enemy,values.secondTargetId)]:[target];
          for(const defender of targets) {
            if(!enemy.field.includes(defender)) continue;
            const doubled=(plan.double || weakness[u.color]===defender.color) &&
              !flags(defender).noWeakness && !value(defender,'noWeakness') &&
              !(has(defender,'白色甲殻') && room.turnNumber===defender.entered+1);
            const hit={...ctx,defender,outcome,returnKillToDeck:perks.returnKillToDeck,forceKill:plan.forceKill?.(values,defender)};
            const dealt=damage(enemy,defender,power*(doubled?2:1),hit);
            log(creature(u).name+' の '+s.name+' → '+creature(defender).name+' に '+dealt+' ダメージ'+(doubled?'（弱点 ×2）':''));
            outcome.damage+=dealt;
            const onDestroy=()=>{
              if(!hit.destroyed) return;
              outcome.destroyed=true;
              if(!perks.noTerritoryHit && !hit.skipTerritory) outcome.drew=territory(enemy,hit) || outcome.drew;
              if(perks.reap && units(enemy).length) afterResponses(()=>
                prompt(p,'螳螂の大鎌',[fieldChoice(enemy)],false,
                  v=>destroy(enemy,unit(enemy,v.targetId),{source:'equipment',owner:p})));
            };
            // A replacement such as 霊体 may still avert destruction. Resolve
            // each hit once, then run the skill's after-attack hook just once.
            if(hit.pending) {
              pendingHits++;
              hit.resume=()=>{
                onDestroy();
                if(--pendingHits===0) finishAttack();
              };
            } else onDestroy();
          }
        }
      }
      if(!pendingHits) finishAttack();
      if(proceed===false || plan.selfDestruct) log(creature(u).name+' が '+s.name+' を使用');
    };
    if(blind) {
      prompt(enemy,s.name,[fieldChoice(enemy,'targetId','攻撃を受ける虫',x=>allowed.includes(x))],false,
        choice=>perform({...v,...choice}));
    } else return perform(v);
  }

  function publicCard(id) {
    if(String(id).startsWith('!')) return {card_id:null,faceDown:true,name:'裏向き'};
    const c=card(id);
    const {card_id,card_no_all,name,cost,hp,skill1_name,skill1_damage,skill1_text,
      skill2_name,skill2_damage,skill2_text,spell_text,card_type,color,description,image_path}=c;
    return {card_id,card_no_all,name,cost,hp,skill1_name,skill1_damage,skill1_text,
      skill2_name,skill2_damage,skill2_text,spell_text,card_type,color,description,image_path,kind:kind(c)};
  }
  function handCard(p,id,i) {
    // Keep the same hand order while deriving a fresh selection menu for this
    // spell, excluding just that physical copy from hand costs and targets.
    const c=card(id);
    p.hand.splice(i,1);
    try {
      const spec=playPlan(p,c);
      const choices=spec?.choices||[];
      const playCostValue=spec ? playCost(p,c,spec,{}) : c.cost;
      return {...publicCard(id),handIndex:i,supported:!!spec,choices,playCost:playCostValue,
        variableCost:typeof spec?.cost==='function',
        error:spec?.error || (unavailable(choices)?'対象がありません':null)};
    } finally {p.hand.splice(i,0,id);}
  }
  function publicField(p,u,self) {
    const statuses=[];
    if(u.poisoned) statuses.push('猛毒・次のダメージで破壊');
    if(u.permanent) statuses.push('回復しないダメージ '+u.permanent);
    if(value(u,'noAttack') || flags(u).noAttack) statuses.push('攻撃不可');
    else if(u.mods.some(m=>m.noAttack && m.from===room.turnNumber+1)) statuses.push('次のターン攻撃不可');
    if(value(u,'shield') || value(u,'attackShield') || value(u,'spellShield')) statuses.push('防御効果あり');
    if(u.destroyAtEnd) statuses.push('ターン終了時に破壊');
    if(u.returnAtEnd) statuses.push('ターン終了時に手札に戻る');
    if(u.hideAtEnd) statuses.push('ターン終了時に裏向きで捨て札へ');
    const inactive=rawSkills(creature(u)).filter(passive).filter(s=>!has(u,s.name.slice(1,-1)));
    let hasAvailableSkill=false;
    const list=attacks(u).map(s=>{
      const {plan,supported,error,choices}=attackPlan(p,u,s);
      if(supported && !error)hasAvailableSkill=true;
      const amount=typeof plan?.damage==='number'?plan.damage:s.damage;
      return {...s,damage:Math.max(0,amount+u.attackBonus),supported,error:self?error:undefined,choices:self?choices:[],
        used:!!plan?.once && u.used.includes(s.index),once:!!plan?.once,selfDestruct:!!plan?.selfDestruct};
    });
    const ready=room.status==='playing' && p.phase==='main' && !prompts.length &&
      p.id===room.turn && hasAvailableSkill;
    return {
      instanceId:u.instanceId,ownerId:u.ownerId,card_id:u.card_id,card:publicCard(u.copyId||u.card_id),
      hp:u.hp,maxHp:u.maxHp,color:u.color,attacks:u.attacks,permanent:u.permanent,
      equipment:u.equipment.map(publicCard),skills:list,attackBonus:u.attackBonus,statuses,
      inactivePassives:inactive.map(s=>s.index),
      turnAttacks:u.turnAttacks,canAttackAgain:u.turnAttacks>0 && ready,
      canAttack:self && ready
    };
  }
  function view(p,self) {
    const shared={
      id:p.id,name:p.name,field:units(p).map(u=>publicField(p,u,self)),
      feed:p.feed.map(publicCard),discard:p.discard.map(publicCard),energy:p.energy,
      territoryCount:p.territory.length,territoryDraws:territoryDraws[p.id],
      deckCount:p.deck.length,phase:p.phase,
      hiddenCount:p.field.length-units(p).length
    };
    if(!self) return {...shared,handCount:p.hand.length};
    return {...shared,hasSetFeed:p.hasSetFeed,canRevive:canRevive(),
      hand:p.hand.map((id,i)=>handCard(p,id,i))};
  }
  function pending(viewer) {
    if(!prompts.length || room.status!=='playing') return {prompt:null,waitingForChoice:false};
    const {id,title,choices,optional,playerId}=prompts[0];
    return playerId===viewer ? {prompt:{id,title,choices,optional},waitingForChoice:false}
      : {prompt:null,waitingForChoice:true};
  }
  function revive(p,msg) {
    const index=Number(msg.index),id=p.discard[index];
    if(!Number.isInteger(index) || !id || id.startsWith('!') || !printed(card(id),'奈落復活')) return '奈落復活の対象を選んでください';
    if(!canRevive()) return '捨て札から虫を場に出せません';
    if(p.energy<6) return 'コストが足りません';
    p.energy-=6;
    p.discard.splice(index,1);
    const u=summon(p,id,{source:'skill',skillName:'奈落復活'});
    u.buried=true;
    log(p.name+' が奈落復活で '+creature(u).name+' を場に出した');
  }
  function act(p,msg) {
    if(room.status!=='playing') return '対戦中ではありません';
    let issue;
    if(msg.action==='resolveChoice') issue=resolve(p,msg);
    else if(prompts.length) return '効果の選択を待っています';
    else if(p.id!==room.turn) return '相手のターンです';
    else if(p.phase!=='main') return 'メインフェーズで使用してください';
    else if(msg.action==='attack') issue=attack(p,msg);
    else if(msg.action==='revive') issue=revive(p,msg);
    else if(msg.action==='playCard'||msg.action==='summon') issue=play(p,msg);
    else issue='不明な操作です';
    if(!issue) settle();
    return issue;
  }
  function endEffects() {
    ending=false;
    for(const p of players) {
      for(const u of [...p.field]) {
        if(!p.field.includes(u)) continue;
        u.damage=0;
        equipment.endTurn(g,p,u);
        // Resolve a temporary summon before its temporary armor expires.
        if(u.destroyAtEnd && !u.returnAtEnd && !u.hideAtEnd && p.field.includes(u)) {
          u.destroyAtEnd=false;
          destroy(p,u,{source:'rule'});
        }
        if(!p.field.includes(u)) continue;
        while(u.endEquipment?.length) detach(p,u,u.endEquipment.pop());
        if(u.returnAtEnd) leave(p,u,'hand');
        else if(u.hideAtEnd) leave(p,u,'discard',true);
        else if(has(u,'黒光り') && !u.equipment.length) destroy(p,u,{source:'rule'});
      }
      for(let i=p.territory.length-1;i>=0;i--) {
        const id=p.territory[i];
        if(id.startsWith('+') && printed(card(id),'毒霧防御')) p.discard.push(bare(p.territory.splice(i,1)[0]));
      }
    }
    refresh();
  }
  function beginTurn() {
    for(const p of players) {
      p.mods=(p.mods||[]).filter(m=>m.until>=room.turnNumber);
      for(const u of p.field) {
        u.mods=u.mods.filter(m=>m.until>=room.turnNumber);
        u.attacks=0;
        u.turnAttacks=0;
        delete u.bonusSkill;
      }
    }
    settle();
  }
  function feed(p,id) {
    p.feed.push(id);
    if(printed(card(id),'黄金虫')) {
      const i=p.feed.length-1;
      prompt(p,'黄金虫',[zoneChoice(p,'discard','index','入れ替える虫',c=>kind(c)==='insect')],true,v=>{
        if(v) [p.feed[i],p.discard[v.index]]=[p.discard[v.index],id];
      });
    }
    settle();
  }
  const g={
    room,card,kind,log,other,discardByOpponent:(p,index)=>reactions.discardByOpponent(g,p,index),printed,creature,owner,any,all,units,unit,has,equipped,canRevive,canAttach,
    mod,buff:mod,value,fieldChoice,zoneChoice,cardOption,flip,prompt,refresh,settle,summon,attach,detach,leave,destroy,damage,
    draw,territory,spellTargets,defend,playFree,canPlayFree,view,publicCard,pending,act,endEffects,beginTurn,feed,expireChoices,
    endTurn:()=>{ ending=true; }, mustEnd:()=>ending, waiting:()=>prompts.length>0
  };
  return g;
}

module.exports={createEngine};
