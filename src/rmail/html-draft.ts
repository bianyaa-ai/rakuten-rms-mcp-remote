import type {Page,Locator} from 'playwright-core';
import {blocked,type HtmlDraft,type Result} from './contracts.js';

export type DraftRow={id:string;cells:string[];editUrl?:string};
export interface HtmlDraftUi {
 list():Promise<DraftRow[]>;
 openFresh():Promise<void>;
 fill(draft:HtmlDraft):Promise<void>;
 preview():Promise<void>;
 save():Promise<void>;
}
const unknownSave=():Result=>({ok:false,status:'verification_required',message:'保存結果不明。再実行せず送信一覧を確認してください'});
export function newHtmlDraft(rows:DraftRow[],prior:DraftRow[],subject:string){
 const ids=new Set(prior.map(r=>r.id));
 const matches=rows.filter(r=>!ids.has(r.id)&&/^\d+$/.test(r.id)&&r.cells.includes(subject)&&r.cells.some(c=>c==='HTMLメール'||c==='HTML'));
 return matches.length===1?matches[0]:undefined;
}
export async function saveHtmlDraft(ui:HtmlDraftUi,draft:HtmlDraft,expiresAt:number):Promise<Result>{
 let submitted=false,stage='送信一覧';
 try{
  const prior=await ui.list();
  if(prior.some(r=>r.cells.includes(draft.subject)))return blocked('同件名の下書きが既に存在します');
  stage='新規HTMLメール画面';await ui.openFresh();
  stage='HTML・テキスト入力';await ui.fill(draft);
  stage='プレビューへの遷移';await ui.preview();
  if(!Number.isFinite(expiresAt)||expiresAt-Date.now()<25000)return blocked('保存・新規ID確認の時間不足。保存未実施');
  stage='保存';submitted=true;await ui.save();
  const row=newHtmlDraft(await ui.list(),prior,draft.subject);
  if(!row)return unknownSave();
  return {ok:true,status:'ok',data:{id:row.id,subject:draft.subject,kind:'HTMLメール',saved:true,scheduled:false,sent:false,editUrl:row.editUrl}};
 }catch{return submitted?unknownSave():blocked(stage+'で停止。保存未実施');}
}

const ORIGIN='https://rmail.rms.rakuten.co.jp';
function sameOrigin(page:Page){
 if(new URL(page.url()).origin!==ORIGIN)throw Error('unexpected origin');
}
async function unique(locator:Locator){
 if(await locator.count()!==1||!await locator.isVisible()||!await locator.isEnabled())throw Error('control not unique or enabled');
 return locator;
}
const named=(page:Page,name:string)=>page.getByRole('link',{name,exact:true}).or(page.getByRole('button',{name,exact:true}));
const heading=async(page:Page,pattern:RegExp)=>{
 if(!(await page.getByText(pattern).count()))throw Error('heading not found');
};
const normal=(s:string)=>s.replace(/\r\n/g,'\n');
// Legacy HTML editor UI. Navigation uses displayed labels only, never direct write endpoints.
// Unrecognized layout stops before the save click. This must be checked on the live shop.
export function makeHtmlDraftUi(page:Page,readList:()=>Promise<DraftRow[]>):HtmlDraftUi{
 const subjectInputs=()=>page.locator('input[type="text"]:visible,input:not([type]):visible');
 const bodyInputs=()=>page.locator('textarea:visible');
 const editorFields=async()=>{
  sameOrigin(page);
  await heading(page,/^\s*(?:■\s*)?HTML部分\s*$/);
  await heading(page,/^\s*(?:■\s*)?テキスト部分\s*$/);
  const inputs=subjectInputs(),bodies=bodyInputs();
  if(await inputs.count()!==2||await bodies.count()!==2)throw Error('unexpected editor controls');
  const subject=inputs.nth(0),title=inputs.nth(1),html=bodies.nth(0),text=bodies.nth(1);
  for(const c of [subject,title,html,text])await unique(c);
  // Confirm that the two single-line fields match their displayed labels.
  const labels=await inputs.evaluateAll(es=>es.map(e=>[
   ...(Array.from((e as HTMLInputElement).labels??[]).map(l=>l.innerText)),
   e.closest('tr')?.innerText??'',e.getAttribute('aria-label')??''
  ].join(' ')));
  if(!/サブジェクト|件名/.test(labels[0])||!/タイトル/.test(labels[1]))throw Error('field labels');
  return {subject,title,html,text};
 };
 return {
  list:readList,
  async openFresh(){
   sameOrigin(page);
   const menu=await unique(named(page,'メール本文編集'));
   await menu.click({timeout:8000});sameOrigin(page);
   await named(page,'HTMLメール').waitFor({state:'visible',timeout:10000});
   await (await unique(named(page,'HTMLメール'))).click({timeout:8000});
   await page.locator('textarea:visible').first().waitFor({state:'visible',timeout:10000});
   const fields=await editorFields();
   if((await Promise.all(Object.values(fields).map(f=>f.inputValue()))).some(v=>v.trim()))throw Error('not a blank new editor');
  },
  async fill(draft){
   const f=await editorFields();
   await f.subject.fill(draft.subject);await f.title.fill(draft.title);await f.html.fill(draft.html);await f.text.fill(draft.textMail);
   const actual=await Promise.all([f.subject.inputValue(),f.title.inputValue(),f.html.inputValue(),f.text.inputValue()]);
   if(actual.some((v,i)=>normal(v)!==normal([draft.subject,draft.title,draft.html,draft.textMail][i])))throw Error('input mismatch');
  },
  async preview(){
   sameOrigin(page);
   await (await unique(page.getByRole('button',{name:'プレビュー画面へ',exact:true}))).click({timeout:8000});
   await page.getByRole('button',{name:'送信一覧に保存する',exact:true}).waitFor({state:'visible',timeout:10000});
   sameOrigin(page);
   // Never select a delivery/confirmation control.
   await unique(page.getByRole('button',{name:'送信一覧に保存する',exact:true}));
  },
  async save(){
   sameOrigin(page);
   await (await unique(page.getByRole('button',{name:'送信一覧に保存する',exact:true}))).click({timeout:8000});
   await page.waitForLoadState('domcontentloaded',{timeout:10000});
   sameOrigin(page);
  }
 };
}
