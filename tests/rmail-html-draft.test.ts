import {describe,it,expect,vi} from 'vitest';
import {saveHtmlDraft,newHtmlDraft,type HtmlDraftUi} from '../src/rmail/html-draft.js';
import {htmlDraftSchema,jobSchema} from '../src/rmail/contracts.js';
const draft={subject:'冬キャンプSALE',title:'本日限定',html:'<table><tr><td><a href="https://item.rakuten.co.jp/iwiss/test/"><img src="https://image.rakuten.co.jp/iwiss/test.jpg"></a></td></tr></table>',textMail:'IWISS TOOLs'};
const old={id:'100',cells:['以前の原稿','HTMLメール']};
const fresh={id:'101',cells:[draft.subject,'HTMLメール']};
function mock(after=[fresh,old]){
 const ui:HtmlDraftUi={list:vi.fn().mockResolvedValueOnce([old]).mockResolvedValueOnce(after),openFresh:vi.fn().mockResolvedValue(undefined),fill:vi.fn().mockResolvedValue(undefined),preview:vi.fn().mockResolvedValue(undefined),save:vi.fn().mockResolvedValue(undefined)};
 return ui;
}
describe('HTML draft only',()=>{
 it('accepts a complete HTML mail and rejects action fields',()=>{
  expect(htmlDraftSchema.safeParse(draft).success).toBe(true);
  expect(htmlDraftSchema.safeParse({...draft,send:true}).success).toBe(false);
  expect(htmlDraftSchema.safeParse({...draft,html:'<script>alert(1)</script>'}).success).toBe(false);
  expect(jobSchema.safeParse({action:'html_draft',...draft}).success).toBe(true);
  expect(jobSchema.safeParse({action:'html_draft',...draft,id:'100'}).success).toBe(false);
 });
 it('fills and saves once, returns only newly listed HTML draft ID',async()=>{
  const ui=mock();
  expect(await saveHtmlDraft(ui,draft,Date.now()+90000)).toMatchObject({ok:true,data:{id:'101',saved:true,scheduled:false,sent:false}});
  expect(ui.fill).toHaveBeenCalledWith(draft);
  expect(ui.save).toHaveBeenCalledTimes(1);
  expect(ui.list).toHaveBeenCalledTimes(2);
 });
 it('stops before any editor operation for duplicate subjects',async()=>{
  const ui=mock();vi.mocked(ui.list).mockReset().mockResolvedValue([fresh]);
  expect(await saveHtmlDraft(ui,draft,Date.now()+90000)).toMatchObject({ok:false,status:'blocked'});
  expect(ui.openFresh).not.toHaveBeenCalled();expect(ui.save).not.toHaveBeenCalled();
 });
 it('stops if the expected editor or preview cannot be identified',async()=>{
  const ui=mock();vi.mocked(ui.preview).mockRejectedValue(Error('not recognized'));
  expect(await saveHtmlDraft(ui,draft,Date.now()+90000)).toMatchObject({ok:false,status:'blocked'});
  expect(ui.save).not.toHaveBeenCalled();
 });
 it('does not save close to the deadline',async()=>{
  const ui=mock();
  expect(await saveHtmlDraft(ui,draft,Date.now()+500)).toMatchObject({ok:false,status:'blocked'});
  expect(ui.save).not.toHaveBeenCalled();
 });
 it('never retries after an ambiguous save or absent new row',async()=>{
  const ui=mock([old]);
  expect(await saveHtmlDraft(ui,draft,Date.now()+90000)).toMatchObject({ok:false,status:'verification_required'});
  expect(ui.save).toHaveBeenCalledTimes(1);
  expect(newHtmlDraft([fresh,{...fresh,id:'102'}],[old],draft.subject)).toBeUndefined();
  const second=mock();vi.mocked(second.save).mockRejectedValue(Error('timeout'));
  expect(await saveHtmlDraft(second,draft,Date.now()+90000)).toMatchObject({ok:false,status:'verification_required'});
  expect(second.save).toHaveBeenCalledTimes(1);
 });
});
