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

    const keyPos = flight.indexOf('"items":', searchPos);
    const nextAt = extractNextRestockAt(flight, keyPos);

    if (Array.isArray(found.items) && found.items.length > 0) {
      const validItems = found.items.filter(
        item => item && typeof item === "object" && typeof item.name === "string"
      );

      if (validItems.length > 0) {
        const units = validItems.map(i => i.price?.unit).filter(Boolean);
        const isMirage = units.some(u => String(u).toLowerCase().includes("fragment"));

        sections.push({
          title: isMirage ? "🌀 ミラージュディーラー" : "🏪 通常ディーラー",
          nextRestockJst: formatJstTime(nextAt),
          items: validItems.map(item => ({
            name: translateFruitName(item.name),
            priceText: formatPriceJp(item.price),
          })),
        });
      }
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
