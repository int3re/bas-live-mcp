import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const fixture=async name=>(await readFile(new URL('../examples/'+name,import.meta.url),'utf8')).replaceAll('\r\n','\n');

test('the compatibility fixture adds only one scoped native rule before the Vidu load',async()=>{
  const base=await fixture('test_vidu_browser.xml');
  const xml=await fixture('test_vidu_browser_fixed.xml');
  const hash=s=>createHash('sha256').update(s).digest('hex');
  assert.equal(hash(base),'c6be500afc6f7f3a140b9f10da92fc10bbf1b377be281e36c9460496efe9886b');
  assert.equal(hash(xml),'d9c3658ac064c0a4a321b55fe15506ef90da81b6ba9ef61b986bbafe61b70e50');
  const start=xml.indexOf('   section_start("", 279005113)!');
  const end=xml.indexOf('   section_start("", 894181759)!');
  assert.ok(start>0 && end>start);
  assert.equal(xml.slice(0,start)+xml.slice(end),base);
  const rule=xml.slice(start,end);
  const data=JSON.parse(Buffer.from(rule.match(/\/\*Dat:([\w+/=]+)\*\//)[1],'base64').toString('utf8'));
  assert.equal(data.s,'requestmaskdeny');
  assert.equal(data.d.find(f=>f.id==='Save').data,'VIDU_ANALYTICS_ID');
  assert.ok(rule.includes('request_deny({or:true,data:['));
  assert.deepEqual([...rule.matchAll(/type:"Starts",value:\("([^"]+)"\)/g)].map(m=>m[1]),[
    'https://www.googletagmanager.com/gtm.js',
    'https://www.googletagmanager.com/gtag/js',
    'https://g.alicdn.com/QTSDK/qt-sdk-javascript/'
  ]);
});

test('standalone Vidu smoke test reads the URL on both sides of the delay',async()=>{
  const xml=await fixture('test_vidu_browser_stable.xml');
  assert.equal(createHash('sha256').update(xml).digest('hex'),
    '95f1e2223d1e813444b01151c4c8677278e1591700e0390dabed003cfd37c6ab');
  const data=[...xml.matchAll(/\/\*Dat:([\w+/=]+)\*\//g)]
    .map(m=>JSON.parse(Buffer.from(m[1],'base64').toString('utf8')));
  assert.deepEqual(data.map(x=>x.s),['log','requestmaskdeny','load','log','url','sleep','url','log']);
  assert.deepEqual(data.filter(x=>x.s==='url').map(x=>x.d.find(d=>d.id==='SaveUrl').data),
    ['TEST_CURRENT_URL','TEST_URL_AFTER_WAIT']);
  assert.match(xml,/VAR_TEST_CURRENT_URL = _result\(\)[\s\S]*sleep\(60000\)![\s\S]*VAR_TEST_URL_AFTER_WAIT = _result\(\)/);
});
