// Serve a compiled Flutter release and the same API routing policy used by the Worker.
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { resolve, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { handle } from './worker.mjs';

const root = resolve(process.argv[2] || fileURLToPath(new URL('../budget/build/web/', import.meta.url)));
const origin = new URL(process.env.BETTER_AUTH_URL || 'http://localhost:8787');
if (origin.protocol !== 'http:' || !['localhost','127.0.0.1'].includes(origin.hostname) || !origin.port) {
  throw new Error('Set BETTER_AUTH_URL to a loopback HTTP origin with a port');
}
const api = process.env.API_ORIGIN || 'http://127.0.0.1:3000';
if (!['127.0.0.1','localhost'].includes(new URL(api).hostname)) throw new Error('Use a loopback API origin');
const entry = resolve(root,'index.html');
statSync(entry);
const types = {'.js':'application/javascript','.html':'text/html','.json':'application/json',
  '.wasm':'application/wasm','.css':'text/css','.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf'};
const assets = {fetch(req) {
  const path = decodeURIComponent(new URL(req.url).pathname);
  let file = resolve(root,'.'+path);
  if (file !== root && !file.startsWith(root+sep)) return new Response(null,{status:404});
  if (file===root || !extname(file)) file=entry;
  if (!statSync(file,{throwIfNoEntry:false})?.isFile()) return new Response(null,{status:404});
  return new Response(Readable.toWeb(createReadStream(file)),{headers:{'Content-Type':types[extname(file)]||'application/octet-stream'}});
}};
createServer(async (incoming,out)=>{
  try {
    if(incoming.headers.host!==origin.host || !incoming.url?.startsWith('/') || incoming.url.startsWith('//')) {
      out.writeHead(400).end(); return;
    }
    const headers=new Headers();
    for (const [k,v] of Object.entries(incoming.headers)) if(typeof v==='string')headers.set(k,v);
    const method=incoming.method;
    const req=new Request(origin.origin+incoming.url,{method,headers,
      ...(['GET','HEAD'].includes(method)?{}:{body:Readable.toWeb(incoming),duplex:'half'})});
    const response=await handle(req,{API_ORIGIN:api,ASSETS:assets},
      (url,options)=>fetch(url,{...options,duplex:'half'}));
    for(const [key,value] of response.headers) if(key!=='set-cookie')out.setHeader(key,value);
    const cookies=response.headers.getSetCookie();
    if(cookies.length)out.setHeader('Set-Cookie',cookies);
    out.writeHead(response.status);
    if(response.body)Readable.fromWeb(response.body).pipe(out);else out.end();
  } catch { if(!out.headersSent)out.writeHead(500);out.end(); }
}).listen(Number(origin.port),'127.0.0.1',()=>console.log('Flutter and browser API at '+origin.origin));
