import {pathToFileURL} from 'node:url';
import {chromium,type Page} from 'playwright-core';
import {createInterface} from 'node:readline/promises';
import {makeHtmlDraftUi,saveHtmlDraft} from './html-draft.js';
import {jobSchema,blocked,type Job,type Result} from './contracts.js';
const ROOT='https://rmail.rms.rakuten.co.jp/';
const EDIT='https://r-mail.rms.rakuten.co.jp';
const listPaths={sent:'?menu=transmit&act=sent_list',draft:'?menu=transmit&act=send_list&service=all',reserved:'?menu=manage&act=presend_list'};
const ok=(data:unknown):Result=>({ok:true,status:'ok',data});
async function navigate(page:Page,path:string){
 await page.goto(ROOT+path,{waitUntil:'domcontentloaded',timeout:20000});
 if(new URL(page.url()).origin!==new URL(ROOT).origin||!(await page.getByRole('link',{name:'RMSメインメニュー',exact:true}).count()))throw Error('session');
}
async function rows(page:Page){
 return page.locator('tr').evaluateAll(rs=>(rs as HTMLTableRowElement[]).filter(r=>r.cells.length>=3&&/^\d+$/.test(r.cells[0].innerText.trim())).map(r=>({id:r.cells[0].innerText.trim(),cells:Array.from(r.cells,c=>c.innerText.trim()),editUrl:Array.from(r.querySelectorAll('a')).find(a=>['再編集','編集'].includes(a.innerText.trim()))?.href})));
}
async function list(page:Page,kind:keyof typeof listPaths){
 await navigate(page,listPaths[kind]);
 const heading={sent:'送信済一覧',draft:'送信一覧',reserved:'予約送信一覧'}[kind];
 if(!(await page.getByText(heading,{exact:true}).count())&&!(await page.getByText('■'+heading,{exact:true}).count()))throw Error('list');
 return rows(page);
}
async function editor(page:Page,url:string,id:string){
 const u=new URL(url);
 if(u.origin!==EDIT||u.pathname!=='/edit/responsive'||!new RegExp('^#/(edit|manage)/responsive_editor/load/'+id+'$').test(u.hash))throw Error('editor URL');
 await page.goto(url,{waitUntil:'domcontentloaded',timeout:20000});
 await page.getByPlaceholder('メール件名を入力').waitFor({state:'visible',timeout:15000});
 if(new URL(page.url()).origin!==EDIT||!page.url().endsWith('/load/'+id))throw Error('editor');
 if(await page.getByText('まだ保存していない編集途中のR-Mailがあります。読み込みますか？',{exact:true}).isVisible())throw Error('unsaved draft');
 await page.locator('[contenteditable=true]').first().waitFor({state:'visible',timeout:15000});
 const close=page.getByRole('button',{name:'閉じる',exact:true});
 if(await close.count()===1&&await close.isVisible())await close.click();
 // Never discard or load an unrelated unsaved draft.
 if(await page.getByText('まだ保存していない編集途中のR-Mailがあります。読み込みますか？',{exact:true}).isVisible())throw Error('unsaved draft');
}
async function readEditor(page:Page){
 return page.evaluate(()=>({subject:(document.querySelector('input[placeholder="メール件名を入力"]') as HTMLInputElement)?.value,blocks:Array.from(document.querySelectorAll('[contenteditable=true]'),e=>({text:(e as HTMLElement).innerText,html:e.innerHTML})),images:Array.from(document.querySelectorAll('img')).filter(i=>i.src.startsWith('https://image.rakuten.co.jp/iwiss/')).map(i=>({src:i.src,href:i.closest('a')?.href})),links:Array.from(new Set(Array.from(document.querySelectorAll('a[href]'),a=>(a as HTMLAnchorElement).href).filter(x=>/^https:\/\/(?:item|www|coupon|search|link)\.rakuten\.co\.jp\//.test(x))))}));
}
export async function execute(page:Page,job:Job,expiresAt=Date.now()+90000):Promise<Result>{
 let submitted=false;
 try{
  if(job.action==='html_draft'){
   if(process.env.RMAIL_ALLOW_HTML_DRAFT!=='1'||process.env.RMAIL_CONFIRMED_SHOP!=='iwiss')return blocked('HTML下書き保存はローカルで明示的に許可し、IWISS店舗にログインしてください');
   return await saveHtmlDraft(makeHtmlDraftUi(page,()=>list(page,'draft')),job,expiresAt);
  }
  if(job.action==='list')return ok({coverage:'first_page',rows:await list(page,job.kind)});
  if(job.action==='slots'){
   await navigate(page,'?menu=transmit&act=reserve_view'+(job.channel==='mobile'?'&mail_type=mobile':''));
   const table=await page.locator('tr').evaluateAll(rs=>(rs as HTMLTableRowElement[]).filter(r=>r.cells.length===8).map(r=>Array.from(r.cells,c=>c.innerText.trim())).filter(r=>/^\d{1,2}:00$/.test(r[0])||r.slice(1).every(c=>/^\d{1,2}\/\d{1,2}/.test(c))));
   if(table.length!==25)throw Error('slot table');
   return ok({channel:job.channel,observedAt:new Date().toISOString(),table});
  }
  if(job.action==='report'){
   await navigate(page,'?menu=manage&act=effect_measurement');
   await page.getByText(/最終集計日：/).waitFor({state:'visible',timeout:15000});
   const data=await page.locator('tr').evaluateAll(rs=>(rs as HTMLTableRowElement[]).filter(r=>r.cells.length===12&&/\d{7,}/.test(r.cells[0].innerText)).map(r=>Array.from(r.cells,c=>c.innerText.trim())));
   return ok({coverage:'default_period_first_page',asOf:await page.getByText(/最終集計日：/).innerText(),rows:data});
  }
  const kind=job.action==='get'?(job.kind??'sent'):'sent';
  const sent=await list(page,kind);
  const source=sent.filter(r=>r.id===job.id&&(kind==='draft'||r.cells.includes('送信完了'))&&r.cells.includes('レスポンシブ'));
  if(source.length!==1||!source[0].editUrl)return blocked('指定一覧の最新ページにあるレスポンシブ原稿のみ対応');
  let priorIds=new Set<string>();
  if(job.action==='draft'){
   if(process.env.RMAIL_ALLOW_DRAFT!=='1'||!job.subject.startsWith('【配信禁止・検証用】')||!job.intro.startsWith('【配信禁止】'))return blocked('検証用下書きのみ許可');
   const drafts=await list(page,'draft');
   priorIds=new Set(drafts.map(r=>r.id));
   if(drafts.some(r=>r.cells.includes(job.subject)))return blocked('同件名の下書きが存在');
  }
  await editor(page,source[0].editUrl,job.id);
  const before=await readEditor(page);
  if(!before.subject||!before.blocks.length||!before.images.length)throw Error('editor data');
  if(job.action==='get')return ok(before);
  if(before.subject!==job.expectedSubject||before.blocks[0].text!==job.expectedIntro)return blocked('複製元内容不一致');
  // Store marker must be in the actual footer; fixed shop, no cross-shop writes.
  if(!(await page.getByText(/IWISS TOOLs 楽天市場店 メールマガジン/).count()))return blocked('店舗未確認');
  const edits=job.edits??[];
  if(edits.some(e=>before.blocks[e.index]?.text!==e.expected))return blocked('本文ブロックの元内容不一致');
  const expected=before.blocks.map((b,i)=>i===0?job.intro:edits.find(e=>e.index===i)?.replacement??b.text);
  await page.getByPlaceholder('メール件名を入力').fill(job.subject);
  await page.locator('[contenteditable=true]').first().fill(job.intro);
  for(const e of edits)await page.locator('[contenteditable=true]').nth(e.index).fill(e.replacement);
  const changed=await readEditor(page);
  if(changed.subject!==job.subject||JSON.stringify(changed.blocks.map(b=>b.text))!==JSON.stringify(expected)||JSON.stringify(before.images)!==JSON.stringify(changed.images)||JSON.stringify(before.links)!==JSON.stringify(changed.links))return blocked('編集内容不一致');
  const save=page.getByRole('button',{name:'送信一覧に保存する',exact:true});
  if(await save.count()!==1||!await save.isEnabled())return blocked('保存不可');
  // Never start a save when the server may already have timed out; leave time for readback.
  if(!Number.isFinite(expiresAt)||expiresAt-Date.now()<45000)return blocked('保存・読戻しの残り時間不足。保存未実施');
  submitted=true;await save.click({timeout:10000});
  await page.getByText('編集内容を保存しました。',{exact:false}).first().waitFor({state:'visible',timeout:15000});
  const drafts=await list(page,'draft');
  const matches=drafts.filter(r=>r.cells.includes(job.subject)&&r.id!==job.id&&!priorIds.has(r.id));
  if(matches.length!==1||!matches[0].editUrl)throw Error('readback');
  await editor(page,matches[0].editUrl,matches[0].id);
  const after=await readEditor(page);
  if(after.subject!==job.subject||JSON.stringify(after.blocks.map(b=>b.text))!==JSON.stringify(expected)||JSON.stringify(after.images)!==JSON.stringify(before.images)||JSON.stringify(after.links)!==JSON.stringify(before.links))throw Error('readback mismatch');
  return ok({id:matches[0].id,sourceId:job.id,subject:after.subject,sendProhibited:true});
 }catch{return submitted?{ok:false,status:'verification_required',message:'保存結果不明。再実行せず送信一覧を確認'}:blocked('認証・画面・原稿の確認に失敗。保存未実施');}
}
async function main(){
 const base=process.env.RMAIL_BRIDGE_URL;
 let token=process.env.RMAIL_BRIDGE_TOKEN;
 if(!token&&base==='https://rmail-readonly-development.up.railway.app'){
  const rl=createInterface({input:process.stdin,output:process.stdout});
  const code=(await rl.question('一回限りの接続コード: ')).trim();rl.close();
  const response=await fetch(base+'/rmail/worker/pair',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code}),redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error('接続コードが無効または期限切れです');
  const data=await response.json() as {token?:string};token=data.token;
 }
 if(!base||!base.startsWith('https://')||!token||token.length<32)throw Error('R-Mail worker configuration missing');
 const browser=await chromium.launch({channel:'chrome',headless:false});
 try{
  const ctx=await browser.newContext();const page=await ctx.newPage();
  await page.goto('https://glogin.rms.rakuten.co.jp/');
  const rl=createInterface({input:process.stdin,output:process.stdout});
  delete process.env.RMAIL_CONFIRMED_SHOP;
  if(process.env.RMAIL_ALLOW_HTML_DRAFT==='1'){
   const shop=await rl.question('IWISS TOOLsのRMSにログインしR-Mailを開き、店舗と新規下書き保存のみを確認したら iwiss と入力: ');
   if(shop.trim()!=='iwiss'){rl.close();throw Error('Shop not confirmed');}
   process.env.RMAIL_CONFIRMED_SHOP='iwiss';
  }else await rl.question('IWISS TOOLsのRMSにログインし、R-Mailを開いてEnter（他のRMS作業を停止）: ');
  rl.close();
  const active=ctx.pages().filter(p=>p.url().startsWith(ROOT));if(active.length!==1)throw Error('R-Mail page not unique');
  const current=active[0];
  const post=(path:string,body:unknown)=>fetch(base.replace(/\/$/,'')+'/rmail/worker/'+path,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
  while(true){
   const response=await post('poll',{});if(response.status===204){await new Promise(r=>setTimeout(r,1500));continue;}if(!response.ok)throw Error('poll failed');
   const envelope=await response.json() as {id:string;job:unknown;expiresAt:number};const parsed=jobSchema.safeParse(envelope.job);
   const result=Date.now()+60000>envelope.expiresAt||!parsed.success?blocked('期限不足または入力不正'):await execute(current,parsed.data,envelope.expiresAt);
   if(!(await post('result',{id:envelope.id,result})).ok)throw Error('result not acknowledged; stop');
   if(result.status==='verification_required')throw Error('Manual verification required; stop');
  }
 }finally{await browser.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
