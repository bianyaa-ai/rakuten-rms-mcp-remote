import * as z from 'zod/v4';

const id=z.string().regex(/^\d{1,12}$/);
const url=z.string().url().refine(v=>{
 try{const u=new URL(v);
 return u.protocol==='https:'&&!u.username&&!u.password&&u.port===''&&
 ['item.rakuten.co.jp','www.rakuten.co.jp','coupon.rakuten.co.jp','search.rakuten.co.jp','link.rakuten.co.jp'].includes(u.hostname);}catch{return false;}
},'楽天HTTPSリンクのみ');
const image=z.string().url().refine(v=>{
 try{const u=new URL(v);
 return u.origin==='https://image.rakuten.co.jp'&&!u.username&&!u.password&&u.pathname.startsWith('/iwiss/');}catch{return false;}
},'IWISS R-Cabinet画像のみ');
const block=z.strictObject({text:z.string().max(20000),html:z.string().max(100000)});
const asset=z.strictObject({src:image,href:url.optional()});
export const draftPlanSchema=z.strictObject({
 sourceId:id,
 expectedSourceSubject:z.string().min(1).max(170),
 subject:z.string().min(1).max(85),
 blocks:z.array(block).min(1).max(200),
 images:z.array(asset).max(100),
 links:z.array(url).max(200),
 textMail:z.string().min(1).max(30000)
});
export type DraftPlan=z.infer<typeof draftPlanSchema>;
const sourceSchema=z.object({subject:z.string(),blocks:z.array(block),images:z.array(asset),links:z.array(url)});
export function checkDraftPlan(plan:DraftPlan,source:unknown,drafts:unknown){
 const issues:string[]=[];
 const remaining=['HTML/画像/リンク反映の実機検証','テキストメール反映と読戻し','PC・スマートフォン実機プレビュー','予約・送信済一覧を含む全ページ重複確認','新規保存・新ID読戻し'];
 const s=sourceSchema.safeParse(source);
 const rows=z.object({coverage:z.literal('first_page'),rows:z.array(z.object({id,cells:z.array(z.string())}))}).safeParse(drafts);
 if(!s.success)issues.push('複製元のDOM読戻しが不足または未対応');
 if(!rows.success)issues.push('送信一覧取得不完全');
 if(rows.success&&rows.data.rows.some(r=>r.cells.includes(plan.subject)))issues.push('同件名の下書きが最新ページに存在');
 if(plan.subject===plan.expectedSourceSubject)issues.push('複製元と同一件名');
 if(!plan.blocks.some(b=>b.text.trim()))issues.push('本文が空');
 if(!plan.blocks.some(b=>b.text.includes('IWISS TOOLs')))issues.push('店舗名を含む本文ブロックがない');
 const expectedLinks=new Set(plan.links);
 if(expectedLinks.size!==plan.links.length)issues.push('リンクの重複');
 if(plan.images.some(a=>a.href&&!expectedLinks.has(a.href)))issues.push('画像リンクがリンク一覧にない');
 const textLinks=plan.textMail.match(/https:\/\/[^\s<>]+/g)??[];
 if(textLinks.some(link=>!expectedLinks.has(link)))issues.push('テキストメールに計画外リンク');
 const changes=s.success?{
 subjectChanged:s.data.subject!==plan.subject,
 blocksChanged:JSON.stringify(s.data.blocks)!==JSON.stringify(plan.blocks),
 imagesChanged:JSON.stringify(s.data.images)!==JSON.stringify(plan.images),
 linksChanged:JSON.stringify([...new Set(s.data.links)].sort())!==JSON.stringify([...expectedLinks].sort())
 }:null;
 if(s.success&&s.data.subject!==plan.expectedSourceSubject)issues.push('複製元件名不一致');
 return {ok:issues.length===0,issues,changes,remaining,sourceId:plan.sourceId,
 coverage:'first_page_only',saved:false,readyToSave:false,readyToSend:false};
}
