import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from './worker.mjs';

const origin = 'https://budget.example.invalid';
const env = {API_ORIGIN:'https://api.example.invalid',ASSETS:{fetch:()=>new Response('Flutter shell')}};
test('deep links use assets and unsupported API paths never fall through to HTML', async () => {
  assert.equal(await (await handle(new Request(origin+'/wallet/0'),env)).text(),'Flutter shell');
  for(const path of ['/api','/api/v1/sms','/api/cron','/api/v1//example.com','/api/queues/process-payment']) {
    assert.equal((await handle(new Request(origin+path),env)).status,404);
  }
});
test('forwards only allowed headers to the pinned upstream and preserves separate cookies',async () => {
  const headers = {Origin:origin,Cookie:'sid=fixture','Content-Type':'application/json',
    Authorization:'discard','X-Forwarded-Host':'discard','X-Cashew-Account':'acct'};
  const req = new Request(origin+'/api/auth/sign-in/email',{method:'POST',headers,body:'{}'});
  const result = await handle(req,env,async (url,init)=>{
    assert.equal(url.href,env.API_ORIGIN+'/api/auth/sign-in/email');
    assert.equal(init.headers.get('x-forwarded-host'),null);
    assert.equal(init.headers.get('authorization'),null);
    assert.equal(init.headers.get('x-cashew-account'),'acct');
    assert.equal(init.headers.get('origin'),origin);
    assert.equal(init.headers.get('cookie'),'sid=fixture');
    assert.equal(init.redirect,'manual');
    return new Response('{}',{headers:[['Set-Cookie','a=1; HttpOnly'],['Set-Cookie','b=2; HttpOnly']]});
  });
  assert.equal(result.status,200);
  assert.equal(result.headers.getSetCookie().length,2);
  assert.match(result.headers.get('cache-control'),/no-store/);
});
test('requires trusted origin, rejects redirects and passes through unauthenticated responses',async () => {
  const get = new Request(origin+'/api/v1/me');
  const post = from=>new Request(origin+'/api/auth/sign-out',{method:'POST',headers:from?{Origin:from}:{}});
  for(const req of [post(),post('https://other.invalid')]) assert.equal((await handle(req,env)).status,403);
  assert.equal((await handle(get,env,()=>Response.redirect('https://other.invalid'))).status,502);
  assert.equal((await handle(get,env,()=>Response.json({error:'unauthorized'},{status:401}))).status,401);
  assert.equal((await handle(get,{...env,API_ORIGIN:'http://external.invalid'})).status,503);
});
test('routes phone management but not phone intake through the browser origin',async () => {
  const call = (method,path)=>handle(new Request(origin+path,{method,headers:{Origin:origin}}),env,()=>Response.json([]));
  const id = '00000000-0000-4000-8000-000000000001';
  for(const [method,path] of [['GET','/api/v1/devices'],['POST','/api/v1/devices'],['DELETE','/api/v1/devices/'+id],['GET','/api/v1/receipts'],
      ['POST','/api/v1/templates/preview'],['PATCH','/api/v1/templates/'+id],['POST','/api/v1/templates/'+id+'/publish'],
      ['POST','/api/v1/rules/simulate'],['PATCH','/api/v1/rules/'+id],['DELETE','/api/v1/contacts/'+id],
      ['GET','/api/v1/receipts/'+id],['POST','/api/v1/receipts/'+id+'/review']]) {
    assert.equal((await call(method,path)).status,200,path);
  }
  assert.equal((await call('GET','/api/v1/devices/'+id)).status,405);
  assert.equal((await call('POST','/api/v1/sms')).status,404);
});
test('routes every ledger resource and grouped write',async () => {
  const call = (method,path)=>handle(new Request(origin+path,{method,headers:{Origin:origin}}),env,()=>Response.json([]));
  const id = '00000000-0000-4000-8000-000000000001';
  for(const [method,path] of [['POST','/api/v1/budgets'],['PATCH','/api/v1/objectives/'+id],['DELETE','/api/v1/recurrences/'+id],
      ['GET','/api/v1/category-limits'],['PATCH','/api/v1/transactions/'+id+'%3A%3Apredict%3A%3A1'],['POST','/api/v1/batch'],
      ['POST','/api/v1/corrections'],['POST','/api/v1/transfers'],['DELETE','/api/v1/transfers/'+id],
      ['POST','/api/v1/imports'],['GET','/api/v1/imports/'+id],['POST','/api/v1/imports/'+id+'/activate'],
      ['GET','/api/v1/settings'],['PUT','/api/v1/settings/theme']]) {
    assert.equal((await call(method,path)).status,200,path);
  }
  assert.equal((await call('GET','/api/v1/batch')).status,405);
  assert.equal((await call('GET','/api/v1/budgets/a%2Fb')).status,404);
});
