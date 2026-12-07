// Stripe 테스트 결제 (Vercel Functions, 주소: /api/checkout)
// Vercel 환경변수 STRIPE_SECRET_KEY에 테스트 키(sk_test_ 또는 rk_test_)를 넣습니다. 실제 결제 키(live)는 일부러 거부합니다.
// 상품 가격표: 결제 금액 조작을 막기 위해 서버가 직접 계산합니다. index.html의 가격을 바꾸면 여기도 함께 바꿔 주세요.
// id: [상품명, 가격, [[옵션, 추가금], ...]]
const CATALOG = {
  c1: ["닭고기 실내묘 사료", 24900, [["2kg", 0], ["5kg", 29000]]],
  d1: ["연어 감자 소형견 사료", 32000, [["2kg", 0], ["6kg", 46000]]],
  c2: ["깃털 낚싯대", 6900, [["핑크", 0]]],
  d2: ["산책 하네스", 21900, [["S 가슴둘레 32~42cm", 0], ["M 가슴둘레 42~54cm", 2000], ["L 가슴둘레 54~68cm", 4000]]],
  c3: ["짜먹는 간식 30개", 12900, [["30개입", 0], ["60개입", 11000]]],
  d3: ["삑삑 공 3개 세트", 9900, [["지름 6cm", 0], ["지름 8cm", 2000]]],
  c4: ["원목 캣타워", 74900, [["3단 120cm", 0]]],
  d4: ["배변패드 100장", 19900, [["중형 45×60cm", 0], ["대형 60×75cm", 6000]]],
  c5: ["후드형 고양이 화장실", 39000, [["화이트", 0]]],
  d5: ["황태 트릿 캔", 14500, [["100g", 0]]],
  c6: ["순환 정수기 2L", 36900, [["2L", 0]]],
  d6: ["도넛 방석", 34900, [["지름 60cm", 0], ["지름 80cm", 13000]]],
  d7: ["오트밀 샴푸", 15900, [["500ml", 0]]],
  c8: ["참치 습식 캔", 1900, [["1개 80g", 0], ["24개 묶음", 38100]]],
  d8: ["터그 로프", 7900, [["35cm", 0]]],
};
const keyOf = () => { const k = (process.env.STRIPE_SECRET_KEY || '').trim(); return /^(sk|rk)_test_/.test(k) ? k : ''; };
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
async function stripe(path, form) {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: form ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${keyOf()}`, 'Stripe-Version': '2026-09-30.endive', ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    body: form ? form.toString() : undefined,
  });
  const d = await r.json();
  if (!r.ok) throw new Error(`Stripe ${r.status}: ${d.error?.code || d.error?.type || ''} ${d.error?.message || ''}`);
  return d;
}

// 준비 여부 확인, 또는 결제 후 돌아왔을 때 결제 결과 확인
export async function GET(request) {
  const id = new URL(request.url, 'http://localhost').searchParams.get('session_id');
  if (!id) return json({ ready: Boolean(keyOf()) });
  if (!keyOf() || !/^cs_test_[A-Za-z0-9]{10,200}$/.test(id)) return json({ error: 'invalid' }, 400);
  try {
    const s = await stripe(`checkout/sessions/${id}`);
    return json({ paid: s.payment_status === 'paid', order: s.client_reference_id, total: s.amount_total });
  } catch (e) { console.error(e.message); return json({ error: 'stripe' }, 502); }
}

export async function POST(request) {
  if (!keyOf()) { console.error('STRIPE_SECRET_KEY가 없거나 테스트 키가 아닙니다'); return json({ error: 'not_ready' }, 503); }
  const origin = request.headers.get('origin') || '';
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  let from = '';
  try { from = new URL(origin).host; } catch {}
  if (!from || from !== host) return json({ error: 'origin' }, 403);

  let b;
  try { const raw = await request.text(); b = raw.length < 8000 ? JSON.parse(raw) : null; } catch { b = null; }
  const items = b && Array.isArray(b.items) && b.items.length > 0 && b.items.length <= 40 ? b.items : null;
  if (!items) return json({ error: 'invalid' }, 400);

  const f = new URLSearchParams({ mode: 'payment', locale: 'ko', 'allowed_payment_method_types[0]': 'card' });
  f.set('branding_settings[display_name]', '멍냥선반'); // 결제창에 보이는 가게 이름
  let sum = 0;
  for (const [i, c] of items.entries()) {
    const p = c && Object.hasOwn(CATALOG, c.id) ? CATALOG[c.id] : null;
    const opt = p && Number.isInteger(c.o) ? p[2][c.o] : null;
    if (!opt || !Number.isInteger(c.n) || c.n < 1 || c.n > 10) return json({ error: 'invalid' }, 400);
    const unit = p[1] + opt[1];
    sum += unit * c.n;
    f.set(`line_items[${i}][quantity]`, c.n);
    f.set(`line_items[${i}][price_data][currency]`, 'krw'); // 원화는 소수점이 없어 그대로 넣습니다
    f.set(`line_items[${i}][price_data][unit_amount]`, unit);
    f.set(`line_items[${i}][price_data][product_data][name]`, `${p[0]} (${opt[0]})`);
  }
  const fee = sum < 30000 ? 3000 : 0;
  if (b.total !== sum + fee) return json({ error: 'price_changed' }, 409);

  const d = new Date(Date.now() + 9 * 3600e3).toISOString();
  const order = `MN${d.slice(2, 10).replace(/-/g, '')}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const ship = 'shipping_options[0][shipping_rate_data]';
  f.set(`${ship}[type]`, 'fixed_amount');
  f.set(`${ship}[fixed_amount][amount]`, fee);
  f.set(`${ship}[fixed_amount][currency]`, 'krw');
  f.set(`${ship}[display_name]`, fee ? '배송비' : '무료배송');
  f.set('shipping_address_collection[allowed_countries][0]', 'KR');
  f.set('phone_number_collection[enabled]', 'true');
  f.set('client_reference_id', order);
  f.set('metadata[order]', order);
  f.set('metadata[memo]', String(b.memo || '').slice(0, 100));
  f.set('payment_intent_data[metadata][order]', order);
  f.set('success_url', `${origin}/?session_id={CHECKOUT_SESSION_ID}`);
  f.set('cancel_url', `${origin}/?pay=cancel`);
  try {
    const s = await stripe('checkout/sessions', f);
    return json({ url: s.url, id: s.id, order });
  } catch (e) { console.error(e.message); return json({ error: 'stripe' }, 502); }
}
