
import http from "node:http";
import crypto from "node:crypto";

const PORT = process.env.PORT || 3000;
const SECRET = process.env.LINE_CHANNEL_SECRET;
const TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN;

const STOCK_URL = "https://bloxfruitsvalues.com/stock";

const HEADERS = {
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
  accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
};

let stockCache = null;
let stockCacheAt = 0;

async function fetchStockPage() {
  let lastError;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(STOCK_URL, {
        headers: HEADERS,
        signal: AbortSignal.timeout(15000),
      });

      if (!response.ok) {
        throw new Error(`Stock HTTP ${response.status}`);
      }

      return await response.text();
    } catch (error) {
      lastError = error;
      if (attempt < 2) {
        await new Promise(resolve =>
          setTimeout(resolve, 750 * (attempt + 1))
        );
      }
    }
  }

  throw lastError;
}

function flightText(html) {
  let output = "";

  for (const match of html.matchAll(
    /self\.__next_f\.push\(([\s\S]*?)\)<\/script>/g
  )) {
    try {
      output += JSON.parse(match[1]);
    } catch {
      // Ignore malformed chunks
    }
  }

  return output;
}

function extractObject(text, key) {
  const index = text.indexOf(key);
  if (index === -1) return null;

  const start = text.indexOf("{", index);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const char = text[i];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }

    if (char === '"') inString = !inString;
    if (inString) continue;

    if (char === "{") depth++;

    if (char === "}") {
      depth--;

      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

async function getDealerStock() {
  if (stockCache && Date.now() - stockCacheAt < 20000) {
    return stockCache;
  }

  const html = await fetchStockPage();
  const flight = flightText(html);

  const snapshot = extractObject(
    flight,
    '"initialSnapshot"'
  );

  if (!snapshot?.normal?.fruits || !snapshot?.mirage?.fruits) {
    throw new Error("Dealer stock data could not be extracted");
  }

  const result = {
    normal: snapshot.normal.fruits.map(f => f.name),
    mirage: snapshot.mirage.fruits.map(f => f.name),
    stale: Boolean(snapshot.stale),
  };

  stockCache = result;
  stockCacheAt = Date.now();

  return result;
}

async function replyMessage(replyToken, text) {
  const response = await fetch(
    "https://api.line.me/v2/bot/message/reply",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN}`,
      },
      body: JSON.stringify({
        replyToken,
        messages: [{ type: "text", text }],
      }),
    }
  );

  if (!response.ok) {
    const detail = await response.text();
    console.error("LINE reply error:", response.status, detail);
  }
}

function formatStock(stock) {
  const normal = stock.normal.length
    ? stock.normal.map(name => `・${name}`).join("\n")
    : "在庫なし";

  const mirage = stock.mirage.length
    ? stock.mirage.map(name => `・${name}`).join("\n")
    : "在庫なし";

  return [
    "🍈 Blox Fruits Dealer",
    "",
    "🟢 Normal Dealer",
    normal,
    "",
    "🌌 Mirage Dealer",
    mirage,
    "",
    stock.stale ? "⚠️ データが古い可能性があります。" : "",
    "📡 Source: bloxfruitsvalues.com",
  ].filter(Boolean).join("\n");
}

async function handleEvent(event) {
  if (
    event.source?.type !== "group" ||
    !event.replyToken ||
    event.message?.type !== "text"
  ) {
    return;
  }

  const message = event.message.text.trim();

  if (message === "ディーラー" || message.toLowerCase() === "dealer") {
    try {
      const stock = await getDealerStock();
      await replyMessage(event.replyToken, formatStock(stock));
    } catch (error) {
      console.error("Dealer error:", error);

      await replyMessage(
        event.replyToken,
        "❌ ディーラー在庫を取得できませんでした。\n少し時間をおいて再度お試しください。"
      );
    }

    return;
  }

  if (message === "接続テスト") {
    await replyMessage(
      event.replyToken,
      "✅ Blox Fruits Botに接続できています！"
    );
    return;
  }

  await replyMessage(
    event.replyToken,
    "メッセージありがとうございます！\n「ディーラー」と送ると在庫を確認できます。"
  );
}

const server = http.createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/webhook") {
    res.writeHead(200);
    return res.end("Blox Fruits Bot is running!");
  }

  try {
    const chunks = [];

    for await (const chunk of req) {
      chunks.push(chunk);
    }

    const body = Buffer.concat(chunks);
    const signature = req.headers["x-line-signature"];

    if (!SECRET || !TOKEN || !signature) {
      res.writeHead(401);
      return res.end("Unauthorized");
    }

    const expected = crypto
      .createHmac("sha256", SECRET)
      .update(body)
      .digest("base64");

    const actualBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);

    if (
      actualBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(actualBuffer, expectedBuffer)
    ) {
      res.writeHead(401);
      return res.end("Invalid signature");
    }

    const data = JSON.parse(body.toString("utf8"));

    res.writeHead(200);
    res.end("OK");

    for (const event of data.events || []) {
      handleEvent(event).catch(error => {
        console.error("Event handling error:", error);
      });
    }
  } catch (error) {
    console.error("Webhook error:", error);

    if (!res.headersSent) {
      res.writeHead(500);
      res.end("Internal Server Error");
    }
  }
});

server.listen(PORT, () => {
  console.log(`Bot running on port ${PORT}`);
});
