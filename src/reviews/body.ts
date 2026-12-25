import * as z from 'zod/v4';

const removed = '[個人情報を削除]';
const maxBodyLength = 4000;
const privateFields = /(^|[。\n、])[ \t]*(?:購入者名|注文者名|宛名|氏名|お名前|名前|住所|お届け先|配送先|郵便番号|電話番号|携帯番号|連絡先|メールアドレス|メール|注文番号|受注番号|追跡番号|会員ID)[ \t]*:[^。\n]+/gu;
const email = /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi;
const order = /\b[0-9]{6}-[0-9]{8}-[A-Z0-9]+\b/gi;
const phone = /(?<!\d)(?:\+81[ -]?|0)\d{1,4}[ -]?\d{1,4}[ -]?\d{4}(?!\d)/g;

// Auto-release only a small vocabulary of complete feedback clauses. Anything
// outside it can include an unlabeled name, address, or other private context.
const feedback = [
  /^(?:商品は|商品が|工具は|工具が|思ったより|とても|少し|やや|かなり)*(?:良かった|よかった|悪かった|使いやすい|使いにくい|使いやすかった|使いにくかった|握りやすい|握りにくい|重かった|軽かった|硬かった|固かった|柔らかかった|小さかった|大きかった)(?:です)?$/u,
  /^(?:梱包|包装|配送|発送|対応|説明|説明書|品質|作り|サイズ|色|持ち手|切れ味)(?:は|が|も)(?:とても|少し|やや|思ったより)?(?:丁寧|雑|早い|速い|遅い|早かった|速かった|遅かった|分かりやすい|分かりにくい|良い|悪い|良かった|悪かった|使いやすい|使いにくい)(?:です|でした)?$/u,
  /^(?:商品|部品|付属品)(?:が|に)(?:届きませんでした|壊れていました|破損していました|入っていませんでした|不足していました|傷がありました)$/u,
  /^(?:無事に届きました|すぐに届きました|予定より早く届きました|予定より遅く届きました|問題なく使えました|うまく使えませんでした|満足しました|とても満足しています|残念でした|期待外れでした|ありがとうございました|また利用したいです)$/u,
];

function safeFeedback(text: string) {
  const clauses = text.replaceAll(removed, '').split(/[。！？!?、\n]/u).map(clause => clause.trim()).filter(Boolean);
  return clauses.length > 0 && clauses.every(clause => feedback.some(pattern => pattern.test(clause)));
}

export const reviewBody = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('available'), text: z.string().max(maxBodyLength).refine(safeFeedback) }),
  z.strictObject({ status: z.enum(['empty', 'manager_review', 'not_collected']), text: z.null() }),
]);
export type ReviewBody = z.infer<typeof reviewBody>;

export function sanitizeReviewBody(raw: string): ReviewBody {
  if (raw.length > maxBodyLength) return { status: 'manager_review', text: null };
  const input = raw.normalize('NFKC').replace(/\r\n?/g, '\n').trim();
  if (!input) return { status: 'empty', text: null };
  const masked = input.replace(privateFields, (_match, separator: string) => separator + removed)
    .replace(email, removed).replace(order, removed).replace(phone, removed);
  const candidate = reviewBody.safeParse({ status: 'available', text: masked });
  return candidate.success ? candidate.data : { status: 'manager_review', text: null };
}
