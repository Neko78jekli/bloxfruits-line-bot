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
      console.log("Next.js detected:", html.includes("__next_f"));
      console.log(
        "initialSnapshot detected:",
        html.includes("initialSnapshot")
      );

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
// CANDIDATE ENDPOINT SEARCH
// ==============================

function findCandidatePaths(text) {
  const matches = new Set();
  const regex = /(?:https?:\/\/[^\s"'<>\\]+|\/(?:api|_next)[^\s"'<>\\]*)/gi;

  for (const match of text.matchAll(regex)) {
    const candidate = match[0];
    const lower = candidate.toLowerCase();

    if (
      lower.includes("api") ||
      lower.includes("stock") ||
      lower.includes("dealer") ||
      lower.includes("fruit") ||
      lower.includes("value") ||
      lower.includes("bloxfruitsvalues")
    ) {
      matches.add(candidate.slice(0, 140));
    }

    if (matches.size >= 40) break;
  }

  return [...matches];
}

// ==============================
// STOCK DATA
// ==============================

async function getDealerStock() {
  if (stockCache && Date.now() - stockCacheAt < 20000) {
    console.log("Using cached dealer stock");
    return stockCache;
  }

  console.log("Fetching dealer stock...");

  const html = await fetchStockPage();
  const flight = flightText(html);

  const combined = `${html}\n${flight}`;
  const candidates = findCandidatePaths(combined);

  console.log("Candidate URLs/paths count:", candidates.length);
  console.log("Candidate URLs/paths:", JSON.stringify(candidates, null, 2));

  throw new Error("Diagnostic mode: candidate paths logged");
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
  console.log("EVENT RECEIVED:", JSON.stringify({
    type: event.type,
    sourceType: event.source?.type,
    messageType: event.message?.type,
    messageText: event.message?.text,
  }));

  if (!event.replyToken) {
    console.log("No reply token. Event skipped.");
    return;
  }

  if (event.message?.type !== "text") {
    console.log("Non-text message skipped.");
    return;
  }

  const message = event.message.text
    .trim()
    .replace(/\s+/g, "");

  const command = message.toLowerCase();

  console.log("Received command:", command);

  if (
    message === "ディーラー" ||
    command === "dealer"
  ) {
    console.log("Dealer command detected.");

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
    await replyMessage(
      event.replyToken,
      "✅ Blox Fruits Botに接続できています！"
    );
    return;
  }

  if (
    message === "ヘルプ" ||
    command === "help"
  ) {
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
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
    });

    return res.end("Blox Fruits Bot is running!");
  }

  if (req.method !== "POST" || pathname !== "/webhook") {
    res.writeHead(404);
    return res.end("Not Found");
  }

  console.log("Webhook request received.");

  try {
    const chunks = [];

    for await (const chunk of req) {
      chunks.push(chunk);
    }

    const body = Buffer.concat(chunks);
    const signature = req.headers["x-line-signature"];

    if (!SECRET || !TOKEN || !signature) {
      console.error("Webhook authentication settings missing.");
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
      console.error("Webhook signature verification failed.");
      res.writeHead(401);
      return res.end("Invalid signature");
    }

    const data = JSON.parse(body.toString("utf8"));

    console.log(
      "Webhook verified. Events:",
      data.events?.length || 0
    );

    res.writeHead(200);
    res.end("OK");

    for (const event of data.events || []) {
      handleEvent(event).catch(error => {
        console.error(
          "Event handling error:",
          error.stack || error
        );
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

// ==============================
// START SERVER
// ==============================

server.listen(PORT, () => {
  console.log(`Bot running on port ${PORT}`);
  console.log("Stock URL:", STOCK_URL);
  console.log("LINE Secret configured:", Boolean(SECRET));
  console.log("LINE Token configured:", Boolean(TOKEN));
});
