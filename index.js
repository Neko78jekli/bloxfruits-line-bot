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

const FRUIT_JP = {
  Rocket: "ロケット",
  Spin: "スピン",
  Blade: "ブレード",
  Spring: "スプリング",
  Bomb: "ボム",
  Smoke: "スモーク",
  Spike: "スパイク",
  Flame: "フレイム",
  Falcon: "ファルコン",
  Eagle: "イーグル",
  Ice: "アイス",
  Sand: "サンド",
  Dark: "ダーク",
  Diamond: "ダイヤモンド",
  Light: "ライト",
  Rubber: "ラバー",
  Barrier: "バリア",
  Ghost: "ゴースト",
  Magma: "マグマ",
  Quake: "クエイク",
  Buddha: "ブッダ",
  Love: "ラブ",
  Spider: "スパイダー",
  Sound: "サウンド",
  Phoenix: "フェニックス",
  Portal: "ポータル",
  Rumble: "ランブル",
  Pain: "ペイン",
  Blizzard: "ブリザード",
  Gravity: "グラビティ",
  Mammoth: "マンモス",
  "T-Rex": "T-レックス",
  Dough: "ドウ",
  Shadow: "シャドウ",
  Venom: "ベノム",
  Control: "コントロール",
  Gas: "ガス",
  Spirit: "スピリット",
  Leopard: "レオパード",
  Yeti: "イエティ",
  Kitsune: "キツネ",
  Dragon: "ドラゴン",
  Creation: "クリエイション",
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
      console.error(`Stock fetch attempt ${attempt} failed:`, error.message);

      if (attempt < 3) {
        await sleep(750 * attempt);
      }
    }
  }

  throw lastError;
}

// ==============================
// NEXT.JS FLIGHT EXTRACTION
// ==============================

function extractFlightText(html) {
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
    } catch {
      // Skip unparseable chunks
    }
  }

  return output;
}

// ==============================
// JSON ARRAY EXTRACTION AROUND KEY
// ==============================

function extractJsonArrayAfter(text, key, fromIndex = 0) {
  const keyIdx = text.indexOf(key, fromIndex);
  if (keyIdx === -1) return null;

  const arrStart = text.indexOf("[", keyIdx + key.length);
  if (arrStart === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = arrStart; i < text.length; i++) {
    const ch = text[i];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (ch === "\\") {
      escaped = true;
      continue;
    }

    if (ch === '"') {
      inString = !inString;
      continue;
    }

    if (inString) continue;

    if (ch === "[") depth++;
    if (ch === "]") {
      depth--;
      if (depth === 0) {
        const rawSlice = text.slice(arrStart, i + 1);
        try {
          return {
            items: JSON.parse(rawSlice),
            keyIndex: keyIdx,
            nextIndex: i + 1,
          };
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

function extractMirageArrays(text, searchLimit) {
  const results = [];
  const keyRegex = /"(?:mirage(?:Stock|Items)?|mirage_stock|mirage_items)"\s*:/gi;
  let match;

  while ((match = keyRegex.exec(text)) !== null) {
    if (match.index >= searchLimit) break;

    const arrStart = text.indexOf("[", match.index + match[0].length);
    if (arrStart === -1 || arrStart >= searchLimit) continue;

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = arrStart; i < searchLimit; i++) {
      const ch = text[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === "[") depth++;
      if (ch === "]") {
        depth--;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(text.slice(arrStart, i + 1));
            if (Array.isArray(parsed)) {
              results.push({ items: parsed, keyIndex: match.index });
            }
          } catch {
            // Skip malformed mirage array
          }
          break;
        }
      }
    }
  }

  return results;
}

function extractNextRestockAt(text, aroundIndex) {
  const windowStart = Math.max(0, aroundIndex - 500);
  const windowText = text.slice(windowStart, aroundIndex + 200);
  const match = windowText.match(/"next":\{"at":"([^"]+)"\}/);
  return match ? match[1] : null;
}

function formatJstTime(isoString) {
  if (!isoString) return null;
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;

  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function translateFruitName(name) {
  const jp = FRUIT_JP[name];
  return jp ? `${jp} (${name})` : name;
}

function formatPriceJp(price) {
  if (!price || price.amount == null) return "";
  const num = Number(price.amount);
  const formatted = Number.isFinite(num)
    ? num.toLocaleString("ja-JP")
    : String(price.amount);

  const unitLower = String(price.unit || "").toLowerCase();
  let unitJp = price.unit || "";
  if (unitLower === "beli") unitJp = "ベリー";
  else if (unitLower.includes("fragment")) unitJp = "フラグメント";

  return unitJp ? `${formatted} ${unitJp}` : formatted;
}

function normalizeFruitItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  return rawItems
    .filter(item => item && typeof item === "object" && typeof item.name === "string")
    .map(item => ({
      name: translateFruitName(item.name),
      priceText: formatPriceJp(item.price),
      unit: item.price?.unit || "",
    }));
}

// ==============================
// STOCK PARSER
// ==============================

async function getDealerStock() {
  if (stockCache && Date.now() - stockCacheAt < 20000) {
    return stockCache;
  }

  const html = await fetchStockPage();
  const flight = extractFlightText(html);

  const rotationsIndex = flight.indexOf('"rotations":');
  const searchLimit = rotationsIndex !== -1 ? rotationsIndex : flight.length;

  const normalSections = [];
  const mirageSections = [];
  let searchPos = 0;

  while (searchPos < searchLimit) {
    const found = extractJsonArrayAfter(flight, '"items":', searchPos);
    if (!found || found.nextIndex > searchLimit) break;

    const nextAt = extractNextRestockAt(flight, found.keyIndex);
    const normalizedItems = normalizeFruitItems(found.items);

    if (normalizedItems.length > 0) {
      const contextWindow = flight.slice(
        Math.max(0, found.keyIndex - 150),
        found.keyIndex + 50
      ).toLowerCase();
      const hasFragmentUnit = normalizedItems.some(i =>
        String(i.unit).toLowerCase().includes("fragment")
      );
      const isMirage = hasFragmentUnit || contextWindow.includes("mirage");

      const section = {
        title: isMirage ? "🌀 ミラージュディーラー" : "🏪 通常ディーラー",
        nextRestockJst: formatJstTime(nextAt),
        items: normalizedItems,
      };

      if (isMirage) {
        mirageSections.push(section);
      } else {
        normalSections.push(section);
      }
    }

    searchPos = found.nextIndex;
  }

  for (const mArr of extractMirageArrays(flight, searchLimit)) {
    const normalizedItems = normalizeFruitItems(mArr.items);
    if (normalizedItems.length > 0) {
      const nextAt = extractNextRestockAt(flight, mArr.keyIndex);
      mirageSections.push({
        title: "🌀 ミラージュディーラー",
        nextRestockJst: formatJstTime(nextAt),
        items: normalizedItems,
      });
    }
  }

  if (normalSections.length === 0 && mirageSections.length === 0) {
    throw new Error("Could not extract any stock items from Flight data");
  }

  const lines = ["🍈 現在のディーラー在庫", ""];

  for (const sec of normalSections) {
    lines.push(sec.title);
    for (const item of sec.items) {
      lines.push(
        item.priceText ? `・${item.name} (${item.priceText})` : `・${item.name}`
      );
    }
    if (sec.nextRestockJst) {
      lines.push(`⏰ 次回更新予定: ${sec.nextRestockJst} (JST)`);
    }
    lines.push("");
  }

  if (mirageSections.length > 0) {
    for (const sec of mirageSections) {
      lines.push(sec.title);
      for (const item of sec.items) {
        lines.push(
          item.priceText ? `・${item.name} (${item.priceText})` : `・${item.name}`
        );
      }
      if (sec.nextRestockJst) {
        lines.push(`⏰ 次回更新予定: ${sec.nextRestockJst} (JST)`);
      }
      lines.push("");
    }
  } else {
    lines.push("🌀 ミラージュディーラー");
    lines.push("・現在在庫なし（または未出現）");
  }

  const resultText = lines.join("\n").trim();
  stockCache = resultText;
  stockCacheAt = Date.now();
  return resultText;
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
      const stockText = await getDealerStock();
      await replyMessage(event.replyToken, stockText);
    } catch (error) {
      console.error("Dealer error:", error.stack || error);
      await replyMessage(
        event.replyToken,
        "❌ ディーラー在庫を取得できませんでした。時間をおいて再度お試しください。"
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
