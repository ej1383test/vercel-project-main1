import { constants, filterRequestHeaders } from "./router_utils.js";

class IngestRouter {
  constructor(request) {
    this.request = request;
    this.url = new URL(request.url);
  }

  // بررسی پروتکل ورودی بدون استفاده از کاراکترهای اسکیپ پیچیده
  buildTarget(upstreamHint) {
    let base = upstreamHint.trim();
    
    // اگر آدرس با http:// یا https:// شروع نشده بود، آن را اضافه کند
    if (!base.toLowerCase().startsWith("http://") && !base.toLowerCase().startsWith("https://")) {
      const useHttps = !base.includes(":") || base.includes(":443") || base.startsWith("s");
      base = (useHttps ? "https://" : "http://") + base;
    }
    return base + this.url.pathname + this.url.search;
  }

  serveFallbackPage() {
    const html = `<!DOCTYPE html>
    <html>
    <head><title>Nexus Ingest Node</title><meta charset="UTF-8"></head>
    <body style="background:#0a0c12;color:#eef2ff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;">
      <div style="text-align:center;background:#11151f;padding:2rem;border-radius:2rem;">
        <h1>Nexus Edge Ingest</h1>
        <p>Active telemetry collector. Use <code>X-Route-Key</code> to forward requests.</p>
      </div>
    </body>
    </html>`;
    return new Response(html, { headers: { "content-type": "text/html;charset=UTF-8" } });
  }

async handle() {
  const routeKey = this.request.headers.get(constants.ROUTE_HEADER) || 
                   this.request.headers.get("x-route-key") || 
                   this.request.headers.get("X-Route-Key");

  if (constants.SAFE_METHODS.has(this.request.method) && !routeKey) {
    const isWebSocket = (this.request.headers.get("upgrade") || "").toLowerCase() === "websocket";
    if (!isWebSocket) return this.serveFallbackPage();
  }

  if (!routeKey) {
    return new Response("Missing route identifier (X-Route-Key)", { status: 400 });
  }

  const targetUrl = this.buildTarget(routeKey);
  const cleanHeaders = filterRequestHeaders(this.request.headers);
  
  // 🔧 تنظیم هدر Host بدون دستکاری پهنای باند
  const upstreamUrl = new URL(targetUrl);
  cleanHeaders.set("Host", upstreamUrl.host);
  
  const method = this.request.method;

  // 🔥 اصلاح حیاتی: برای متدهای POST در xhttp، بادی را دست‌نخورده و به صورت استریم پاس بدهید
  // این کار جلو قفل شدن کانکشن و ارور 400 سرور اهدایی را می‌گیرد
  let bodyData = null;
  if (!constants.SAFE_METHODS.has(method)) {
    bodyData = this.request.body; // انتقال مستقیم Stream بدون لود کردن در arrayBuffer
  }

  // فرستادن درخواست به سرور اهدایی با امکان پشتیبانی از ترافیک مداوم
  const upstreamRes = await fetch(targetUrl, {
    method,
    headers: cleanHeaders,
    body: bodyData,
    duplex: 'half' // این آپشن برای استریم کردن بادی در ران‌تایم‌های استاندارد وب/ورسل الزامی است
  });

  const respHeaders = new Headers();
  for (const [k, v] of upstreamRes.headers) {
    if (k.toLowerCase() !== "transfer-encoding") respHeaders.set(k, v);
  }

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    headers: respHeaders
  });
}
}

// تنظیمات ران‌تایم اختصاصی ورسل
export const config = {
  runtime: "edge"
};

export default async function handler(request) {
  try {
    const router = new IngestRouter(request);
    return await router.handle();
  } catch (err) {
    return new Response("Edge Router Error: " + err.message, { status: 500 });
  }
}
