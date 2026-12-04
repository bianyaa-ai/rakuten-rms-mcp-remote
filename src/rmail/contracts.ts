import * as z from 'zod/v4';
const id=z.string().regex(/^\d{1,12}$/);
export const jobSchema=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('list'),kind:z.enum(['sent','draft','reserved'])}),
 z.strictObject({action:z.literal('get'),id}),
 z.strictObject({action:z.literal('report')}),
 z.strictObject({action:z.literal('slots'),channel:z.enum(['pc','mobile'])}),
 z.strictObject({action:z.literal('draft'),id,expectedSubject:z.string().min(1).max(170),subject:z.string().startsWith("【配信禁止・検証用】").max(85),expectedIntro:z.string().min(1).max(1000),intro:z.string().startsWith("【配信禁止】").max(1000)})
]);
export type Job=z.infer<typeof jobSchema>;
export const resultSchema=z.strictObject({ok:z.boolean(),status:z.enum(['ok','blocked','verification_required']),data:z.unknown().optional(),message:z.string().max(500).optional()});
export type Result=z.infer<typeof resultSchema>;
export const blocked=(message:string):Result=>({ok:false,status:'blocked',message});
