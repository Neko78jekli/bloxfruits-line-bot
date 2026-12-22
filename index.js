import http from "node:http";
import crypto from "node:crypto";

const PORT = process.env.PORT || 3000;
const SECRET = process.env.LINE_CHANNEL_SECRET;
const TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN;

const STOCK_URL = "https://bloxfruitsvalues.com/stock";
const LINE_REPLY_URL = "https://api.line.me/v2/bot/message/reply";

const HEADERS = {
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
  accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
};

let stockCache = null;
let stockCacheAt = 0;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ==============================
// STOCK PAGE
// ==============================

async function fetchStockPage() {
  let lastError;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      console.log(`Stock fetch attempt: ${attempt}/3`);

      const response = await fetch(STOCK_URL, {
        headers: HEADERS,
        signal: AbortSignal.timeout(15000),
      });

      console.log("Stock HTTP status:", response.status);

      if (!response.ok) {
        throw new Error(`Stock HTTP ${response.status}`);
      }

      const html = await response.text();
      console.log("Stock HTML length:", html.length);
      return html;
    } catch (error) {
      lastError = error;
      console.error(`Stock fetch attempt ${attempt} failed:`, error.message);

      if (attempt < 3) {
        await sleep(750 * attempt);
      }
    }
  }

  throw lastError;
}

// ==============================
// NEXT.JS DATA EXTRACTION
// ==============================

function flightText(html) {
  let output = "";

  const scripts = html.matchAll(
    /self\.__next_f\.push\(([\s\S]*?)\)\s*<\/script>/g
  );

  for (const match of scripts) {
    try {
      const parsed = JSON.parse(match[1]);

      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === "string") {
            output += item + "\n";
          }
        }
      } else if (typeof parsed === "string") {
        output += parsed + "\n";
      }
    } catch (error) {
      console.warn("Flight chunk parse skipped:", error.message);
    }
  }

  console.log("Flight text length:", output.length);
  return output;
}

// ==============================
// STOCK STRUCTURE INSPECTION
// ==============================

async function getDealerStock() {
  if (stockCache && Date.now() - stockCacheAt < 20000) {
    console.log("Using cached dealer stock");
    return stockCache;
  }

  console.log("Fetching dealer stock...");

  const html = await fetchStockPage();
  const flight = flightText(html);

  const markers = ["lastInStock", "settleUntil", '"items":'];
  for (const marker of markers) {
    const idx = flight.indexOf(marker);
    console.log(`Marker "${marker}": index=${idx}`);
    if (idx !== -1) {
      console.log(
        `Stock structure context (${marker}):`,
        flight.slice(Math.max(0, idx - 300), idx + 800)
      );
    }
  }

  throw new Error("Diagnostic mode: stock structure logged");
}

// ==============================
// LINE REPLY
// ==============================

async function replyMessage(replyToken, message) {
  if (!TOKEN) {
    throw new Error("LINE_CHANNEL_ACCESS_TOKEN is missing");
  }

  const response = await fetch(LINE_REPLY_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({
      replyToken,
      messages: [
        {
          type: "text",
          text: message.slice(0, 4900),
        },
      ],
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    const detail = await response.text();
    console.error("LINE reply error:", response.status, detail);
    throw new Error(`LINE reply failed: HTTP ${response.status}`);
  }

  console.log("LINE reply successful.");
}

// ==============================
// EVENT HANDLER
// ==============================

async function handleEvent(event) {
  if (!event.replyToken || event.message?.type !== "text") {
    return;
  }

  const message = event.message.text.trim().replace(/\s+/g, "");
  const command = message.toLowerCase();

  if (message === "ディーラー" || command === "dealer") {
    try {
      const stock = await getDealerStock();
      await replyMessage(event.replyToken, JSON.stringify(stock));
    } catch (error) {
      console.error("Dealer error:", error.stack || error);
      await replyMessage(
        event.replyToken,
        "❌ ディーラー在庫を取得できませんでした。\n\nRender Logsで原因を確認してください。"
      );
    }
    return;
  }

  if (message === "接続テスト") {
    await replyMessage(event.replyToken, "✅ Blox Fruits Botに接続できています！");
    return;
  }

  if (message === "ヘルプ" || command === "help") {
    await replyMessage(
      event.replyToken,
      "🍈 Blox Fruits Bot\n\n「ディーラー」→ 在庫確認\n「接続テスト」→ 接続確認"
    );
    return;
  }

  await replyMessage(
    event.replyToken,
    "メッセージありがとうございます！\n「ディーラー」と送ると在庫を確認できます。"
  );
}

// ==============================
// WEBHOOK SERVER
// ==============================

const server = http.createServer(async (req, res) => {
  const pathname = new URL(
    req.url,
    `http://${req.headers.host || "localhost"}`
  ).pathname;

  if (req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Blox Fruits Bot is running!");
  }

  if (req.method !== "POST" || pathname !== "/webhook") {
    res.writeHead(404);
    return res.end("Not Found");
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
        console.error("Event handling error:", error.stack || error);
      });
    }
  } catch (error) {
    console.error("Webhook error:", error.stack || error);
    if (!res.headersSent) {
      res.writeHead(500);
      res.end("Internal Server Error");
    }
  }
});

server.listen(PORT, () => {
  console.log(`Bot running on port ${PORT}`);
});
