import type {BrowserContext,Page} from 'playwright-core';
import {validateRows,type CampaignRow} from './model.js';
const HOME='https://mainmenu.rms.rakuten.co.jp/';
const LIST='https://shop-point-multiplier.rms.rakuten.co.jp/rpoint-plus/?module=CpRegistry&action=CampaignList';
const POINT_ORIGIN='https://shop-point-multiplier.rms.rakuten.co.jp';
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function guard(page:Page){
 if(new URL(page.url()).origin!==POINT_ORIGIN||!(await page.getByText('店舗別ポイント変倍',{exact:true}).count()))throw new Error('Wrong page');
}
async function readPage(page:Page){
 await page.locator('.ganttview-vtheader-item').first().waitFor({state:'visible'});
 return page.evaluate(()=>{
  const items=[...document.querySelectorAll('.ganttview-vtheader-item')].filter(e=>e.getClientRects().length>0);
  const rows=items.flatMap(e=>{
   const id=e.querySelector('.ganttview-vtheader-id')?.textContent?.trim()||'';
   if(!/^\d+$/.test(id))return [];
   const name=e.querySelector('.name_link')?.textContent?.trim()||'';
   const block=[...document.querySelectorAll('.ganttview-block[id]')].filter(b=>b.id===id&&b.getClientRects().length>0);
   return [{id,name,statusClass:block.length===1?block[0].className:''}];
  });
  const matches=[...document.body.innerText.matchAll(/(\d+)件～(\d+)件（全\s*(\d+)件）/g)];
  if(matches.length!==1)throw new Error('Pagination unverified');
  return {rows,first:Number(matches[0][1]),last:Number(matches[0][2]),total:Number(matches[0][3])};
 });
}
export async function pointRead(context:BrowserContext,shop:string,query:{kind:'list'|'detail';id?:string}){
 const page=await context.newPage();
 page.setDefaultTimeout(8000);
 try{
  await page.goto(HOME,{waitUntil:'domcontentloaded',timeout:12000});
  if(new URL(page.url()).origin!==new URL(HOME).origin||await page.getByText(shop,{exact:true}).count()!==1)throw new Error('Shop verification failed');
  await page.goto(LIST,{waitUntil:'domcontentloaded',timeout:12000});
  await guard(page);
  const rows:CampaignRow[]=[];
  let total=-1;
  for(let n=1;n<=10;n++){
   const data=await readPage(page);
   if(n===1)total=data.total;
   if(total!==data.total||total>300||data.first!==rows.length+1||data.last-data.first+1!==data.rows.length)throw new Error('Page count mismatch');
   if(query.kind==='detail'&&data.rows.some(r=>r.id===query.id)){
    const item=page.locator('.ganttview-vtheader-item').filter({has:page.locator('.ganttview-vtheader-id').filter({hasText:new RegExp('^'+query.id+'$')})});
    if(await item.count()!==1)throw new Error('ID not unique');
    const link=item.locator('a.name_link');
    if(await link.count()!==1)throw new Error('Link mismatch');
    await link.click();await page.locator('select[name="point_rate"]').waitFor({state:'visible'});await guard(page);
    const field=async(name:string)=>{const f=page.locator('[name="'+name+'"]');if(await f.count()!==1||!await f.isVisible())throw new Error('Field mismatch');return f.inputValue();};
    const parts=async(prefix:string)=>(await field(prefix+'[m]'))+'-'+(await field(prefix+'[d]'))+'T'+(await field(prefix+'[h]'));
    const end=page.locator('#no_endDate');if(await end.count()!==1)throw new Error('End flag mismatch');
    const detail={id:query.id!,name:await field('campaign_name'),multiplier:Number(await field('point_rate')),startMonthDayHour:await parts('start_datetime'),endMonthDayHour:await end.isChecked()?null:await parts('end_datetime'),yearVerified:false as const};
    if(!data.rows.find(x=>x.id===query.id&&x.name===detail.name)||!Number.isInteger(detail.multiplier)||detail.multiplier<2||detail.multiplier>20)throw new Error('Detail mismatch');
    return {ok:true as const,kind:'detail' as const,shop,detail};
   }
   rows.push(...data.rows);
   if(rows.length===total){
    if(query.kind==='detail')throw new Error('Campaign not found');
    return {ok:true as const,kind:'list' as const,shop,total,rows:validateRows(rows,total)};
   }
   const next=page.getByRole('link',{name:String(n+1),exact:true});
   if(await next.count()!==1)throw new Error('Next page ambiguous');
   await next.click();
   // Wait for the visible first ID to change, not arbitrary retries of navigation.
   await page.waitForFunction(old=>[...document.querySelectorAll('.ganttview-vtheader-id')].some(e=>/^\d+$/.test(e.textContent?.trim()||'')&&e.textContent?.trim()!==old)&&![...document.querySelectorAll('.ganttview-vtheader-id')].some(e=>e.textContent?.trim()===old),data.rows[0]?.id,{timeout:8000});
   await guard(page);
  }
  throw new Error('Page limit');
 }catch{return {ok:false as const,message:'店舗・ログイン・画面構造・一覧完全性の確認に失敗。RMSで手動確認してください。変更なし。'};}
 finally{await page.close().catch(()=>{});}
}
export async function runPointReadWorker(context:BrowserContext,base:string,token:string,shop:string){
 if(process.env.POINT_READ_APPROVED!=='1'||process.env.POINT_READ_ENABLED!=='1')return;
 const post=(path:string,body:unknown)=>fetch(base+'/store-point/worker/'+path,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
 // Independently poll without blocking existing RPP worker; no writes to RMS.
 for(;;){
  try{
   const poll=await post('poll',{});
   if(poll.status===204){await sleep(2500);continue;}
   if(!poll.ok)throw new Error('Poll failed');
   const j=await poll.json() as {id:string;query:{kind:'list'|'detail';id?:string};expiresAt:number};
   if(!/^[\da-f-]{36}$/.test(j.id)||!['list','detail'].includes(j.query?.kind)||(j.query.kind==='detail'&&!/^\d+$/.test(j.query.id||'')))throw new Error('Invalid read job');
   const result=Date.now()+90000>j.expiresAt?{ok:false,message:'読取期限不足'}:await pointRead(context,shop,j.query);
   const sent=await post('result',{id:j.id,result});if(!sent.ok)throw new Error('Result unacknowledged');
  }catch{console.error('店舗ポイント専用Worker停止。管理者が接続を確認してください。');return;}
 }
}
