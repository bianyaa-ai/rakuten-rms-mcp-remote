import {describe,it,expect} from 'vitest';
import {draftPlanSchema,checkDraftPlan} from '../src/rmail/draft-plan.js';
const url='https://item.rakuten.co.jp/iwiss/test/';
const src='https://image.rakuten.co.jp/iwiss/cabinet/test.jpg';
const plan={sourceId:'12345678',expectedSourceSubject:'old',subject:'new',
 blocks:[{text:'IWISS TOOLs 新しい原稿',html:'<p>IWISS TOOLs 新しい原稿</p>'}],
 images:[{src,href:url}],links:[url],textMail:'IWISS TOOLs\n'+url};
const source={subject:'old',blocks:[{text:'old',html:'<p>old</p>'}],images:[],links:[]};
const drafts={coverage:'first_page',rows:[]};
describe('campaign draft preflight (no write)',()=>{
 it('identifies differences without asserting save or send readiness',()=>{
  expect(checkDraftPlan(draftPlanSchema.parse(plan),source,drafts)).toMatchObject({ok:true,changes:{subjectChanged:true,blocksChanged:true,imagesChanged:true,linksChanged:true},saved:false,readyToSave:false,readyToSend:false,coverage:'first_page_only'});
 });
 it('rejects mismatched source or duplicate draft',()=>{
  const r=checkDraftPlan(plan,{...source,subject:'other'},{...drafts,rows:[{id:'98765432',cells:['new']}]});
  expect(r.ok).toBe(false);
  expect(r.issues).toContain('複製元件名不一致');
  expect(r.issues).toContain('同件名の下書きが最新ページに存在');
 });
 it('rejects missing readback and does not call it ready',()=>{
  expect(checkDraftPlan(plan,{},{})).toMatchObject({ok:false,saved:false,readyToSave:false,readyToSend:false,changes:null});
 });
 it('rejects external URLs and non-shop image paths',()=>{
  for(const link of ['https://example.com/','http://item.rakuten.co.jp/iwiss/test/','bad url','https://item.rakuten.co.jp.evil.test/'])expect(draftPlanSchema.safeParse({...plan,links:[link]}).success).toBe(false);
  expect(draftPlanSchema.safeParse({...plan,images:[{src:'https://image.rakuten.co.jp/other/cabinet/test.jpg'}]}).success).toBe(false);
  expect(draftPlanSchema.safeParse({...plan,send:true}).success).toBe(false);
 });
 it('flags unmatched image and text links',()=>{
  expect(checkDraftPlan({...plan,links:[]},source,drafts).issues).toEqual(expect.arrayContaining(['画像リンクがリンク一覧にない','テキストメールに計画外リンク']));
 });
});