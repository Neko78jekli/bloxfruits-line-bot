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

  for (const mArr of extractMirageArrays(flight, searchLimit)) {
    const normalizedItems = normalizeFruitItems(mArr.items);
    if (normalizedItems.length > 0) {
      const nextAt = extractNextRestockAt(flight, mArr.keyIndex);
      sections.push({
        title: "🌀 ミラージュディーラー",
        nextRestockJst: formatJstTime(nextAt),
        items: normalizedItems,
      });
    }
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
