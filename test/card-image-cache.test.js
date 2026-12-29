'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {once} = require('node:events');
const {spawn} = require('node:child_process');
const {createImageCache} = require('../card-image-cache');
const catalog = require('../mushi_cards/cards.json');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const [id,other] = catalog.slice(0,2).map(c=>c.card_id);

async function fixture(t) {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'mushi-images-'));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const root=await fs.realpath(tmp);
  const source=path.join(root,'my pictures');
  const game=path.join(root,'game');
  const images=path.join(game,'mushi_cards','images');
  await fs.mkdir(source);
  await fs.mkdir(images,{recursive:true});
  return {source,game,images,copy:createImageCache(game,source)};
}

test('simultaneous requests share a single import, without overwriting an existing card',async t=>{
  const {source,images,copy}=await fixture(t);
  await fs.writeFile(path.join(source,id+'.png'),png);
  const a=copy(id);
  assert.equal(copy(id),a);
  assert.deepEqual(await a,png);
  const target=path.join(images,id+'.png');
  assert.deepEqual(await fs.readFile(target),png);
  // A local file installed between the initial miss and publication wins.
  await fs.writeFile(target,'installed by user');
  assert.equal((await copy(id)).toString(),'installed by user');
  assert.deepEqual(await fs.readdir(images),[id+'.png']);
});

test('invalid or incomplete files are not cached and can be retried',async t=>{
  const {source,images,copy}=await fixture(t);
  assert.equal(await copy(id),null);
  const input=path.join(source,id+'.png');
  const damaged=Buffer.from(png);
  damaged[42]^=1;
  for(const data of ['not a PNG',png.subarray(0,-4),damaged]) {
    await fs.writeFile(input,data);
    assert.equal(await copy(id),null);
  }
  assert.deepEqual(await fs.readdir(images),[]);
  await fs.writeFile(input,png);
  assert.deepEqual(await copy(id),png);
});

test('server imports only requested catalog PNGs and serves them after a restart without the source',
  {timeout:15000},async t=>{
    const {source,game,images}=await fixture(t);
    const project=path.join(__dirname,'..');
    for(const file of await fs.readdir(project)){
      if(file==='server.js' || file==='card-image-cache.js' || /^battle-.*\.js$/.test(file))
        await fs.copyFile(path.join(project,file),path.join(game,file));
    }
    await fs.writeFile(path.join(game,'mushi_cards','cards.json'),JSON.stringify(catalog.slice(0,2)));
    const unknown='0'.repeat(32);
    for(const key of [id,other,unknown]) await fs.writeFile(path.join(source,key+'.png'),png);
    async function run(library,check) {
      const proc=spawn(process.execPath,['server.js'],{cwd:game,env:{
        ...process.env,PORT:'0',MUSHI_IMAGE_SOURCE:library,NODE_PATH:path.join(project,'node_modules')
      }});
      const exit=once(proc,'exit');
      try {
        const [line]=await Promise.race([once(proc.stdout,'data'),exit]);
        const port=String(line).match(/localhost:(\d+)/)[1];
        const url='http://127.0.0.1:'+port+'/mushi_cards/images/';
        await check((key,method='GET')=>fetch(url+key+'.png?v=1',{method}));
      } finally {
        proc.kill();
        await exit;
      }
    }
    await run(source,async get=>{
      assert.equal((await get(unknown)).status,404);
      assert.equal((await get(other,'HEAD')).status,404);
      assert.deepEqual(await fs.readdir(images),[]);
      const results=await Promise.all([get(id),get(id)]);
      for(const res of results){
        assert.equal(res.status,200);
        assert.equal(res.headers.get('content-type'),'image/png');
        assert.deepEqual(Buffer.from(await res.arrayBuffer()),png);
      }
      assert.deepEqual(await fs.readdir(images),[id+'.png']);
      assert.deepEqual(await fs.readFile(path.join(images,id+'.png')),png);
    });
    await fs.unlink(path.join(source,id+'.png'));
    await run('',async get=>{
      assert.deepEqual(Buffer.from(await (await get(id)).arrayBuffer()),png);
      assert.equal((await get(other)).status,404);
    });
  });
