const cors = (origin, env) => ({
  "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Vary": "Origin"
});
const json = (data, status=200, headers={}) => new Response(JSON.stringify(data), {
  status, headers: {"Content-Type":"application/json; charset=utf-8", ...headers}
});
const escapeHtml = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function telegram(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)
  });
  const data = await r.json();
  if (!data.ok) throw new Error(data.description || "Telegram API error");
  return data.result;
}
function makeNumber() {
  return `SV-${new Date().getUTCFullYear()}-${crypto.randomUUID().slice(0,8).toUpperCase()}`;
}
export default {
 async fetch(request, env) {
  const headers = cors(request.headers.get("Origin"), env);
  if (request.method === "OPTIONS") return new Response(null,{headers});
  const url = new URL(request.url);
     if (url.pathname === "/setup-webhook" && request.method === "POST") {
    if (request.headers.get("Authorization") !== `Bearer ${env.TELEGRAM_WEBHOOK_SECRET}`) {
      return json({error:"Unauthorized"},401,headers);
    }
    try {
      const result = await telegram(env,"setWebhook",{
        url:"https://sivkovia-government-api.pistoletovaleksandr53.workers.dev/telegram/webhook",
        secret_token:env.TELEGRAM_WEBHOOK_SECRET,
        allowed_updates:["message","callback_query"]
      });
      return json({ok:true,result},200,headers);
    } catch(e) {
      return json({ok:false,error:"Webhook registration failed"},500,headers);
    }
  }
   if (url.pathname === "/telegram/register" && request.method === "POST") {
  if (request.headers.get("X-Setup-Secret") !== env.TELEGRAM_WEBHOOK_SECRET) {
    return json({error:"Unauthorized"},401,headers);
  }
  const result = await telegram(env,"setWebhook",{
    url: `${url.origin}/telegram/webhook`,
    secret_token: env.TELEGRAM_WEBHOOK_SECRET,
    allowed_updates: ["callback_query"]
  });
  return json({ok:true,result},200,headers);
}
  if (url.pathname === "/health") return json({ok:true,service:"Sivkovia portal API"},200,headers);
  if (url.pathname === "/api/applications" && request.method === "POST") {
    try {
      const body = await request.json();
      if (!body || typeof body.serviceId !== "string" || typeof body.title !== "string" || !body.answers || typeof body.answers !== "object" || Array.isArray(body.answers)) return json({error:"Некорректная заявка"},400,headers);
      const raw = JSON.stringify(body.answers);
      if (raw.length > 12000) return json({error:"Слишком большой объём данных"},413,headers);
      const number = makeNumber();
      await env.DB.prepare("INSERT INTO applications (number, service_id, title, answers_json, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)")
        .bind(number, body.serviceId.slice(0,80), body.title.slice(0,180), raw, new Date().toISOString()).run();
      const lines = Object.entries(body.answers).slice(0,12).map(([k,v]) => `<b>${escapeHtml(k)}</b>: ${escapeHtml(typeof v === "string" ? v.slice(0,300) : JSON.stringify(v).slice(0,300))}`);
      const message = `<b>Новая заявка Сивковии</b>\nНомер: <code>${number}</code>\nУслуга: ${escapeHtml(body.title)}\n\n${lines.join("\n") || "Ответы не указаны"}`;
      await telegram(env,"sendMessage",{
        chat_id:env.ADMIN_TELEGRAM_ID, text:message, parse_mode:"HTML",
        reply_markup:{inline_keyboard:[[
          {text:"✅ Одобрить",callback_data:`approve:${number}`},
          {text:"❌ Отклонить",callback_data:`reject:${number}`}
        ]]}
      });
      return json({ok:true,number,status:"pending"},201,headers);
    } catch(e) {
      return json({error:"Не удалось зарегистрировать заявку. Проверьте настройки сервера."},500,headers);
    }
  }
  if (url.pathname === "/telegram/webhook" && request.method === "POST") {
    if (!env.TELEGRAM_WEBHOOK_SECRET || request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET) return json({error:"Unauthorized"},401,headers);
    try {
      const update = await request.json();
      const q = update.callback_query;
      if (q) {
        if (String(q.from?.id) !== String(env.ADMIN_TELEGRAM_ID)) {
          await telegram(env,"answerCallbackQuery",{callback_query_id:q.id,text:"Нет доступа",show_alert:true});
          return json({ok:true},200,headers);
        }
        const [action, number] = String(q.data || "").split(":");
        if (!["approve","reject"].includes(action) || !number) return json({ok:true},200,headers);
        const status = action === "approve" ? "approved" : "rejected";
        const result = await env.DB.prepare("UPDATE applications SET status=?, reviewed_at=? WHERE number=? AND status='pending'")
          .bind(status,new Date().toISOString(),number).run();
        const changed = result.meta?.changes || 0;
        await telegram(env,"answerCallbackQuery",{callback_query_id:q.id,text:changed ? (action==="approve"?"Заявка одобрена":"Заявка отклонена") : "Заявка уже рассмотрена"});
        if (changed && q.message) {
          const label = action === "approve" ? "ОДОБРЕНА" : "ОТКЛОНЕНА";
          await telegram(env,"editMessageReplyMarkup",{chat_id:q.message.chat.id,message_id:q.message.message_id,reply_markup:{inline_keyboard:[]}});
          await telegram(env,"sendMessage",{chat_id:env.ADMIN_TELEGRAM_ID,text:`Заявка ${number}: ${label}.`});
        }
      }
      return json({ok:true},200,headers);
    } catch(e) { return json({error:"Webhook processing failed"},500,headers); }
  }
  return json({error:"Not found"},404,headers);
 }
};
