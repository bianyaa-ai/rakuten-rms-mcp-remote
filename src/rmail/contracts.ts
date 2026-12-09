import * as z from 'zod/v4';
const id=z.string().regex(/^\d{1,12}$/);
export const textEdits=z.array(z.strictObject({index:z.number().int().min(1).max(200),expected:z.string().max(1000),replacement:z.string().max(1000)})).max(40).refine(a=>new Set(a.map(x=>x.index)).size===a.length,'duplicate block');
// HTML source is supplied as text, never executed by the worker.
export const htmlDraftFields={
 subject:z.string().trim().min(1).max(127).refine(v=>!/[\r\n]/.test(v)),
 title:z.string().trim().min(1).max(1024).refine(v=>!/[\r\n]/.test(v)),
 html:z.string().min(1).max(100000).refine(v=>v.trim().length>0&&!/<\s*\/?\s*(script|iframe|object|embed|form|input|button|meta|link|base|svg|math)\b/i.test(v)&&!/(?:\bon[a-z]+\s*=|javascript\s*:)/i.test(v),'HTMLメールに使用できない要素'),
 textMail:z.string().min(1).max(16000).refine(v=>v.trim().length>0)
};
export const htmlDraftSchema=z.strictObject(htmlDraftFields);
export type HtmlDraft=z.infer<typeof htmlDraftSchema>;
export const isWriteJob=(job:{action:string})=>job.action==='draft'||job.action==='html_draft';
export const jobSchema=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('list'),kind:z.enum(['sent','draft','reserved'])}),
 z.strictObject({action:z.literal('get'),id,kind:z.enum(['sent','draft']).optional()}),
 z.strictObject({action:z.literal('report')}),
 z.strictObject({action:z.literal('slots'),channel:z.enum(['pc','mobile'])}),
 z.strictObject({action:z.literal('html_draft'),...htmlDraftFields}),
 z.strictObject({action:z.literal('draft'),id,expectedSubject:z.string().min(1).max(170),subject:z.string().startsWith("【配信禁止・検証用】").max(85),expectedIntro:z.string().min(1).max(1000),intro:z.string().startsWith("【配信禁止】").max(1000),edits:textEdits.optional()})
]);
export type Job=z.infer<typeof jobSchema>;
export const resultSchema=z.strictObject({ok:z.boolean(),status:z.enum(['ok','blocked','verification_required']),data:z.unknown().optional(),message:z.string().max(500).optional()});
export type Result=z.infer<typeof resultSchema>;
export const blocked=(message:string):Result=>({ok:false,status:'blocked',message});
