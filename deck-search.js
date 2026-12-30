'use strict';

// Use the same local catalog for the editor and for the search tests.
const DeckSearch = (() => {
  const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase()
    .replace(/[ぁ-ゖ]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60));
  const distinct = values => [...new Set(values.filter(v => v != null && v !== ''))];
  const numbers = values => distinct(values).sort((a,b) => a-b);
  const japanese = new Intl.Collator('ja', {numeric:true});
  const typeOf = c => c.card_type === '虫' ? '虫' : c.color === '強化' ? '強化' : '術';

  // Match full catalog names so similarly named promotions stay out of the menu.
  // The first booster is recorded without a numeric suffix.
  const officialPacks = [
    {label:'スターターセット', value:'蟲神器　スターターセット'},
    ...Array.from({length:8}, (_,i) => ({
      label:`第${i+1}弾`, value:`蟲神器　ブースターパック${i===0 ? '' : i+1}`
    }))
  ];

  function indexCard(card) {
    const type = typeOf(card);
    // A family can follow the distribution sentence or end with a space.
    const family = type === '虫'
      ? card.description?.match(/(?:^|。)\s*([^。\s]+科)(?=[。\s]|$)/u)?.[1] || '' : '';
    let records = [];
    try {
      const parsed = JSON.parse(card.records_json || '[]');
      if (Array.isArray(parsed)) records = parsed;
    } catch { /* A missing pack record should not hide the card. */ }
    const rarities = distinct(records.map(r => r.rarity));
    const packs = distinct(records.map(r => r.pack_name));
    const attacks = [];
    if (type === '虫') {
      for (const n of [1,2]) {
        const name = card['skill'+n+'_name'];
        const damage = card['skill'+n+'_damage'];
        if (name && !/^[＜<]/.test(name) && Number.isFinite(damage)) attacks.push(damage);
      }
    }
    const text = normalize([
      card.name, card.name_ruby, card.card_no, card.skill1_name, card.skill1_text,
      card.skill2_name, card.skill2_text, card.spell_name, card.spell_text, card.description,
      card.illustrator
    ].filter(Boolean).join(' '));
    return {card,type,family,rarities,packs,attacks,text,records};
  }

  function buildIndex(cards) {
    const rows = cards.map(indexCard);
    const packs = distinct(rows.flatMap(r=>r.packs));
    const order = ['N','R','SR','LR','UR'];
    return {
      rows,
      families:distinct(rows.map(r=>r.family)).sort(japanese.compare),
      rarities:distinct(rows.flatMap(r=>r.rarities)).sort((a,b)=>order.indexOf(a)-order.indexOf(b)),
      packs,
      packOptions:officialPacks.filter(({value})=>packs.includes(value)),
      cost:numbers(cards.map(c=>c.cost)),
      hp:numbers(cards.map(c=>c.hp)),
      attack:numbers(rows.flatMap(r=>r.attacks))
    };
  }

  const present = value => value != null && value !== '';
  function numericFilter(filters,key) {
    const mode = filters[key+'Mode'];
    const start = filters[key], end = filters[key+'Max'];
    const hasStart = present(start), hasEnd = mode==='range' && present(end);
    if (!hasStart && !hasEnd) return null;
    const min = !hasStart || mode==='max' ? -Infinity : Number(start);
    const max = mode==='range' ? (hasEnd ? Number(end) : Infinity)
      : mode==='min' ? Infinity : Number(start);
    return n => Number.isFinite(n) && min<=n && n<=max;
  }

  function search(index,filters={}) {
    const terms = normalize(filters.query).split(/\s+/).filter(Boolean);
    const family = normalize(filters.family);
    const cost = numericFilter(filters,'cost');
    const hp = numericFilter(filters,'hp');
    const attack = numericFilter(filters,'attack');
    const {type,color,rarity,pack} = filters;
    return index.rows.filter(row => {
      const c=row.card;
      if (type && type!=='all' && row.type!==type) return false;
      if (color && c.color!==color) return false;
      if (family && !(family.endsWith('科') ? row.family===family : row.family.includes(family))) return false;
      // Both conditions must refer to the same printing on a reissued card.
      if ((rarity || pack) && !row.records.some(r=>
        (!rarity || r.rarity===rarity) && (!pack || r.pack_name===pack))) return false;
      if (cost && !cost(c.cost)) return false;
      if (hp && !hp(c.hp)) return false;
      if (attack && !row.attacks.some(attack)) return false;
      return terms.every(term=>row.text.includes(term));
    });
  }
  return {buildIndex,search,typeOf,normalize};
})();

if (typeof module !== 'undefined') module.exports = DeckSearch;
