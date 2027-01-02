'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const ROOT = path.join(__dirname,'..');

async function start(t) {
  const server=spawn(process.execPath,['server.js'],{cwd:ROOT,env:{...process.env,PORT:'0'}});
  t.after(()=>server.kill());
  const [line]=await once(server.stdout,'data');
  const port=String(line).match(/localhost:(\d+)/)[1];
  // http.request keeps "..", unlike fetch.
  return route=>new Promise((resolve,reject)=>{
    http.get({host:'127.0.0.1',port,path:route,agent:false},res=>{
      const chunks=[];
      res.on('data',c=>chunks.push(c));
      res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks)}));
    }).on('error',reject);
  });
}

test('serve every file the page uses',async t=>{
  const get=await start(t);
  const html=fs.readFileSync(path.join(ROOT,'online.html'),'utf8');
  const linked=[...html.matchAll(/(?:src|href)="([^":#]+\.(?:js|css))"/g)].map(m=>m[1]);
  assert.ok(linked.length>10);
  const audio=fs.readdirSync(path.join(ROOT,'audio')).map(f=>'audio/'+f);
  const images=fs.readdirSync(path.join(ROOT,'mushi_cards/images')).filter(f=>f.endsWith('.png')).map(f=>'mushi_cards/images/'+f);
  for(const file of ['online.html','index.html',...linked,...audio,...images,'mushi_cards/cards.json','mushi_cards/deck-index.json']){
    const {status,body}=await get('/'+file+'?v=1');
    assert.equal(status,200,file);
    assert.ok(body.equals(fs.readFileSync(path.join(ROOT,file))),file);
  }
  assert.ok((await get('/')).body.equals(Buffer.from(html)));
  assert.match((await get('/index.html')).body.toString(),/url=online\.html/);
});

test('malformed addresses do not stop the server',async t=>{
  const get=await start(t);
  for(const route of ['/%','/%E0%A4%A','/%ff'])assert.equal((await get(route)).status,400,route);
  assert.equal((await get('/online.html%00')).status,404);
  assert.equal((await get('/')).status,200);
});

test('do not expose files outside the game client',async t=>{
  // A sibling whose name begins with the project directory's name.
  const sibling=fs.mkdtempSync(ROOT+'-');
  t.after(()=>fs.rmSync(sibling,{recursive:true}));
  fs.writeFileSync(path.join(sibling,'secret.txt'),'secret');
  const get=await start(t);
  const outside=path.basename(sibling)+'/secret.txt';
  for(const route of ['/server.js','/battle-ai.js','/package.json','/.git/config','/.git/HEAD','/node_modules/ws/package.json',
    '/mushi_cards/cards.sqlite3','/mushi_cards/','/../'+outside,'/%2e%2e%2f'+outside,'/audio/../server.js'])
    assert.equal((await get(route)).status,404,route);
});
