import http from "node:http";
import crypto from "node:crypto";

const PORT = process.env.PORT || 3000;
const SECRET = process.env.LINE_CHANNEL_SECRET;
const TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN;

const STOCK_URL = "https://bloxfruitsvalues.com/stock";
const VALUE_PAGE_URLS = [
  "https://bloxfruitsvalues.com/value-list/fruits",
  "https://bloxfruitsvalues.com/value-list",
  "https://bloxfruitsvalues.com/",
];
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

// 別名・表記ゆれ -> { label, baseEnName }
const SPECIAL_DISPLAY_ITEMS = [
  { label: "赤マグネット (Mammoth)", baseEnName: "Mammoth" },
  { label: "マグネット (Mammoth)", baseEnName: "Mammoth" },
  { label: "紫ランブル (Rumble)", baseEnName: "Rumble" },
];

const FRUIT_ALIASES = {
  赤マグネット: "Mammoth",
  マグネット: "Mammoth",
  紫ランブル: "Rumble",
  tレックス: "T-Rex",
  trex: "T-Rex",
  "t-rex": "T-Rex",
  キツネ: "Kitsune",
  ドラゴン: "Dragon",
  マンモス: "Mammoth",
  ランブル: "Rumble",
  マグマ: "Magma",
};

let stockCache = null;
let stockCacheAt = 0;

let valueCache = null;
let valueCacheAt = 0;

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

  const sections = [];
  let searchPos = 0;

  while (searchPos < searchLimit) {
    const found = extractJsonArrayAfter(flight, '"items":', searchPos);
    if (!found || found.nextIndex > searchLimit) break;

    const nextAt = extractNextRestockAt(flight, found.keyIndex);
    const normalizedItems = normalizeFruitItems(found.items);

    if (normalizedItems.length > 0) {
      const contextWindow = flight
        .slice(Math.max(0, found.keyIndex - 150), found.keyIndex + 50)
        .toLowerCase();
      const hasFragmentUnit = normalizedItems.some(i =>
        String(i.unit).toLowerCase().includes("fragment")
      );
      const isMirage = hasFragmentUnit || contextWindow.includes("mirage");

      sections.push({
        title: isMirage ? "🌀 ミラージュディーラー" : "🏪 通常ディーラー",
        nextRestockJst: formatJstTime(nextAt),
        items: normalizedItems,
      });
    }

    searchPos = found.nextIndex;
  }

  if (sections.length === 0) {
    throw new Error("Could not extract any stock items from Flight data");
  }

  const lines = ["🍈 現在のディーラー在庫", ""];

  for (const sec of sections) {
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

  const resultText = lines.join("\n").trim();
  stockCache = resultText;
  stockCacheAt = Date.now();
  return resultText;
}

// ==============================
// FRUIT VALUES PARSER
// ==============================

function isValidTradeValueToken(token) {
  if (!token) return false;
  const cleaned = String(token).trim().replace(/^["']|["']$/g, "");
  if (!cleaned) return false;
  if (/^\d+(\.\d+)?[KMB]$/i.test(cleaned)) return true;
  if (/^\d[\d,]*(\.\d+)?$/.test(cleaned)) return true;
  return false;
}

function extractValuesFromFlight(flight, targetEnName) {
  if (!flight || !targetEnName) return null;

  const escaped = targetEnName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const nameRegex = new RegExp(`"${escaped}"`, "i");
  const match = nameRegex.exec(flight);
  if (!match) return null;

  const snippet = flight.slice(
    Math.max(0, match.index - 80),
    Math.min(flight.length, match.index + 450)
  );

  const normalMatch = snippet.match(
    /"(?:normalValue|regularValue|physicalValue|tradeValue|value)"\s*:\s*("?[^",}\]\s]+"?)/i
  );
  const permMatch = snippet.match(
    /"(?:permanentValue|permValue|permanent)"\s*:\s*("?[^",}\]\s]+"?)/i
  );

  const rawNormal = normalMatch ? String(normalMatch[1]).replace(/^["']|["']$/g, "") : null;
  const rawPerm = permMatch ? String(permMatch[1]).replace(/^["']|["']$/g, "") : null;

  return {
    normal: isValidTradeValueToken(rawNormal) ? rawNormal : null,
    permanent: isValidTradeValueToken(rawPerm) ? rawPerm : null,
  };
}

function formatTradeNumber(raw) {
  if (!isValidTradeValueToken(raw)) return "-";
  const cleaned = String(raw).trim().replace(/,/g, "");
  if (/^\d+(\.\d+)?[KMB]$/i.test(cleaned)) return cleaned.toUpperCase();

  const num = Number(cleaned);
  if (!Number.isFinite(num)) return "-";
  if (num >= 1_000_000_000) {
    return `${(num / 1_000_000_000).toFixed(2).replace(/\.?0+$/, "")}B`;
  }
  if (num >= 1_000_000) {
    return `${(num / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
  }
  if (num >= 1_000) {
    return `${(num / 1_000).toFixed(2).replace(/\.?0+$/, "")}K`;
  }
  return num.toLocaleString("ja-JP");
}

async function fetchCombinedValueFlight() {
  if (valueCache !== null && Date.now() - valueCacheAt < 60000 * 5) {
    return valueCache;
  }

  let combinedFlight = "";
  for (const url of VALUE_PAGE_URLS) {
    try {
      const res = await fetch(url, {
        headers: HEADERS,
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) {
        const html = await res.text();
        combinedFlight += "\n" + extractFlightText(html);
      }
    } catch {
      // 取得できないURLはスキップ
    }
  }

  const mammothIdx = combinedFlight.indexOf("Mammoth");
  if (mammothIdx !== -1) {
    console.log(
      "Mammoth flight debug:",
      combinedFlight.slice(Math.max(0, mammothIdx - 120), mammothIdx + 300)
    );
  }

  valueCache = combinedFlight;
  valueCacheAt = Date.now();
  return combinedFlight;
}

async function getAllFruitValuesText() {
  const flight = await fetchCombinedValueFlight();
  const lines = ["📊 ブロフル実の価値一覧", ""];

  for (const [enName, jpName] of Object.entries(FRUIT_JP)) {
    const info = extractValuesFromFlight(flight, enName);
    const normalText = info?.normal ? formatTradeNumber(info.normal) : "-";
    const permText = info?.permanent ? formatTradeNumber(info.permanent) : "-";
    lines.push(`・${jpName} (${enName}): 通常 ${normalText} / 永久 ${permText}`);
  }

  lines.push("");
  lines.push("【別名・表記ゆれ参考】");

  for (const special of SPECIAL_DISPLAY_ITEMS) {
    const info = extractValuesFromFlight(flight, special.baseEnName);
    const normalText = info?.normal ? formatTradeNumber(info.normal) : "-";
    const permText = info?.permanent ? formatTradeNumber(info.permanent) : "-";
    lines.push(`・${special.label}: 通常 ${normalText} / 永久 ${permText}`);
  }

  return lines.join("\n").slice(0, 4900);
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

  if (message === "価値一覧" || message === "全価値" || command === "values") {
    try {
      const listText = await getAllFruitValuesText();
      await replyMessage(event.replyToken, listText);
    } catch (error) {
      console.error("Values error:", error.stack || error);
      await replyMessage(
        event.replyToken,
        "❌ 価値一覧を取得できませんでした。時間をおいて再度お試しください。"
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
      "🍈 Blox Fruits Bot\n\n「ディーラー」→ 在庫確認\n「価値一覧」→ 実の価値一覧\n「接続テスト」→ 接続確認"
    );
    return;
  }

  await replyMessage(
    event.replyToken,
    "メッセージありがとうございます！\n「ディーラー」で在庫、「価値一覧」で価値一覧を確認できます。"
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
