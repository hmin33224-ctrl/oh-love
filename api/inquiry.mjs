// 고객 문의를 Resend로 발송하는 서버 기능 (Vercel Functions, 주소: /api/inquiry)
// Vercel의 Settings > Environment Variables에 넣을 값. 바꾼 뒤에는 다시 배포해야 합니다. 코드에는 절대 적지 않습니다.
//   RESEND_API_KEY  (비밀) Resend API 키
//   COMPLIANT_TO    문의를 받을 사장님 이메일 
//   COMPLIANT_FROM  메일을 보내는 주소. Resend에서 인증한 도메인이어야 합니다. 예: help@내도메인.com
// COMPLIANT_FROM이 없거나 resend.dev 주소면 테스트 모드: 고객 안내 메일은 보내지 않습니다.
const KINDS = ['상품', '주문과 배송', '교환과 반품', '기타'];
const SHOP = '멍냥선반';
const settings = env => {
  const from = (env.COMPLIANT_FROM || env.COMPLAINT_FROM || '').trim();
  return {
    key: (env.RESEND_API_KEY || '').trim(),
    to: (env.COMPLIANT_TO || env.COMPLAINT_TO || env.COMPLIAINT_TO || '').trim(),
    from: from ? (from.includes('<') ? from : `${SHOP} <${from}>`) : `${SHOP} <onboarding@resend.dev>`,
    confirm: Boolean(from) && !/@resend\.dev>?$/i.test(from),
  };
};
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
// 메일 제목에 줄바꿈이 섞이지 않게 정리
const line = (v, max) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

async function send(cfg, key, mail) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(mail),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${await r.text()}`);
}

// 페이지가 문의 기능 준비 여부를 확인할 때 사용
export function GET() {
  const env = process.env;
  const cfg = settings(env);
  return json({ ready: Boolean(cfg.key && cfg.to), confirm: cfg.confirm });
}

export async function POST(request) {
  const env = process.env;
  const cfg = settings(env);
  if (!cfg.key || !cfg.to) console.error('환경변수 없음:', [!cfg.key && 'RESEND_API_KEY', !cfg.to && 'COMPLIANT_TO'].filter(Boolean).join(', '));
  if (!cfg.key || !cfg.to) return json({ error: 'not_ready' }, 503);
  // 우리 쇼핑몰 페이지에서 온 요청만 허용
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  let from = '';
  try { from = new URL(request.headers.get('origin')).host; } catch {}
  if (!from || from !== host) return json({ error: 'origin' }, 403);

  let b;
  try {
    const raw = await request.text();
    if (raw.length > 8000) return json({ error: 'too_large' }, 413);
    b = JSON.parse(raw);
  } catch { b = null; }
  if (!b || typeof b !== 'object') return json({ error: 'invalid' }, 400);
  if (b.website) return json({ ok: true, confirmed: false }); // 사람에게 안 보이는 칸을 채운 스팸 봇

  const name = line(b.name, 40), email = line(b.email, 120), kind = line(b.kind, 20);
  const product = line(b.product, 60), order = line(b.order, 40);
  const message = (typeof b.message === 'string' ? b.message : '').trim().slice(0, 1000);
  if (!name || !message || !KINDS.includes(kind) || b.agree !== true || !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) return json({ error: 'invalid' }, 400);
  const id = /^[0-9a-f-]{36}$/.test(b.id) ? b.id : crypto.randomUUID(); // 다시 눌러도 한 번만 발송

  // 1) 사장님에게 문의 메일. 답장을 누르면 고객에게 바로 갑니다.
  try {
    await send(cfg, `shop-${id}`, {
      from: cfg.from, to: [cfg.to], reply_to: email, subject: `[${SHOP} 문의] ${kind}, ${name}님`,
      text: [`종류: ${kind}`, ...(product ? [`상품: ${product}`] : []), ...(order ? [`주문번호: ${order}`] : []), `이름: ${name}`, `이메일: ${email}`, '', message].join('\n'),
    });
  } catch (e) { console.error(e.message); return json({ error: 'send_failed' }, 502); }
  console.log('문의 메일 발송 완료');

  // 2) 고객에게 접수 안내 메일. 스팸 발송에 악용되지 않도록 고객이 쓴 글은 넣지 않습니다.
  let confirmed = false;
  if (cfg.confirm) {
    try {
      await send(cfg, `customer-${id}`, {
        from: cfg.from, to: [email], reply_to: cfg.to, subject: `[${SHOP}] 문의가 접수됐습니다`,
        text: `안녕하세요, ${SHOP}입니다.\n\n보내주신 문의(${kind})가 잘 접수됐습니다.\n확인한 뒤 이 이메일로 답변드리겠습니다.\n\n직접 문의하지 않으셨다면 이 메일은 무시하셔도 됩니다.\n\n${SHOP} 드림`,
      });
      confirmed = true;
      console.log('고객 안내 메일 발송 완료');
    } catch (e) { console.error(e.message); }
  }
  return json({ ok: true, confirmed });
}
