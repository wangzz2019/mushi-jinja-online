import json, re, sqlite3, time, sys
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
from concurrent.futures import ThreadPoolExecutor, as_completed

BASE='https://bsymntn.com'
OUT=Path('mushi_cards'); OUT.mkdir(exist_ok=True)
IMG=OUT/'images'; IMG.mkdir(exist_ok=True)
DB=OUT/'cards.sqlite3'
HEAD={'User-Agent':'Mozilla/5.0 (compatible; MushiJinjaResearch/1.0)'}

def fetch(url, retries=3):
    for i in range(retries):
        try:
            req=Request(url,headers=HEAD)
            with urlopen(req,timeout=30) as r: return r.read()
        except Exception:
            if i==retries-1: raise
            time.sleep(0.5*(i+1))

def next_data(url):
    s=fetch(url).decode('utf-8','replace')
    m=re.search(r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>',s,re.S)
    if not m: raise RuntimeError('NEXT_DATA not found: '+url)
    return json.loads(m.group(1))

print('Reading card pack index...')
index=fetch(BASE+'/cardlist').decode('utf-8','replace')
pack_links=re.findall(r'href="(/search\?[^\"]*pack_id=[^\"]+[^\"]*)"',index)
pack_links=[x.replace('&amp;','&').replace('page_size=30','page_size=100') for x in dict.fromkeys(pack_links)]
print(f'packs: {len(pack_links)}')

cards={}
for n,path in enumerate(pack_links,1):
    try:
        data=next_data(BASE+path)['props']['pageProps']
        for c in data.get('cards',[]): cards[c['card_id']]=c
        print(f'  [{n:02d}/{len(pack_links)}] {data.get("pageTitle","")} -> {len(data.get("cards",[]))}')
    except Exception as e: print('pack error',path,e,file=sys.stderr)
print('unique cards from index:',len(cards))

# fetch detail pages concurrently
def detail(cid):
    return cid, next_data(BASE+'/card/'+cid)['props']['pageProps']['card']

details={}; errors=[]
with ThreadPoolExecutor(max_workers=8) as ex:
    futs={ex.submit(detail,cid):cid for cid in cards}
    for i,f in enumerate(as_completed(futs),1):
        cid=futs[f]
        try: details[cid]=f.result()[1]
        except Exception as e: errors.append((cid,str(e)))
        if i%25==0 or i==len(futs): print(f'details {i}/{len(futs)}')
print('details ok:',len(details),'errors:',len(errors))

conn=sqlite3.connect(DB)
conn.execute('DROP TABLE IF EXISTS cards')
conn.execute('''CREATE TABLE cards (
 card_id TEXT PRIMARY KEY, card_no TEXT, card_no_all INTEGER, name TEXT, name_ruby TEXT,
 card_type TEXT, color TEXT, cost INTEGER, hp INTEGER,
 skill1_name TEXT, skill1_damage INTEGER, skill1_text TEXT,
 skill2_name TEXT, skill2_damage INTEGER, skill2_text TEXT,
 spell_name TEXT, spell_text TEXT, description TEXT, illustrator TEXT,
 records_json TEXT, image_url TEXT, image_path TEXT, source_url TEXT
)''')
rows=[]
for cid,c in details.items():
    m=c.get('mushi') or {}; s1=m.get('skill1') or {}; s2=m.get('skill2') or {}; sp=c.get('spell') or {}
    illustrator=(c.get('illustrator') or {}).get('name','')
    image_url=f'{BASE}/img/card/{cid}.png'; image_path=IMG/f'{cid}.png'
    rows.append((cid,c.get('card_no'),c.get('card_no_all'),c.get('name'),c.get('name_ruby'),
      '虫' if c.get('mushi') else '術',c.get('type') or m.get('color'),c.get('cost'),m.get('hp'),
      s1.get('name'),s1.get('damage'),s1.get('text'),s2.get('name'),s2.get('damage'),s2.get('text'),
      sp.get('name'),sp.get('text'),m.get('description') or sp.get('description'),illustrator,
      json.dumps(c.get('records',[]),ensure_ascii=False),image_url,str(image_path),BASE+'/card/'+cid))
conn.executemany('INSERT INTO cards VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',rows)
conn.commit()

# JSON export for easy frontend import
cols=[x[1] for x in conn.execute('PRAGMA table_info(cards)')]
with (OUT/'cards.json').open('w',encoding='utf-8') as f: json.dump([dict(zip(cols,row)) for row in rows],f,ensure_ascii=False,indent=2)

# download card images
def image_job(row):
    cid=row[0]; p=IMG/f'{cid}.png'
    if p.exists() and p.stat().st_size>0: return cid,True,None
    try:
        p.write_bytes(fetch(f'{BASE}/img/card/{cid}.png'))
        return cid,True,None
    except Exception as e: return cid,False,str(e)
img_errors=[]
with ThreadPoolExecutor(max_workers=8) as ex:
    futs=[ex.submit(image_job,row) for row in rows]
    for i,f in enumerate(as_completed(futs),1):
        cid,ok,err=f.result()
        if not ok: img_errors.append((cid,err))
        if i%25==0 or i==len(futs): print(f'images {i}/{len(futs)}')

meta={'source':'https://bsymntn.com/cardlist','packs':len(pack_links),'cards':len(rows),'detail_errors':errors,'image_errors':img_errors,'generated_at':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())}
(OUT/'scrape_meta.json').write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding='utf-8')
conn.close()
print('done',meta)
