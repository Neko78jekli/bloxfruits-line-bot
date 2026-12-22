
function logAround(text, keyword, radius = 500) {
  const index = text.toLowerCase().indexOf(keyword.toLowerCase());

  if (index === -1) {
    console.log(`"${keyword}" not found.`);
    return;
  }

  console.log(
    `--- ${keyword} preview ---\n`,
    text.slice(
      Math.max(0, index - radius),
      Math.min(text.length, index + radius)
    )
  );
}

async function getDealerStock() {
  if (stockCache && Date.now() - stockCacheAt < 20000) {
    console.log("Using cached dealer stock");
    return stockCache;
  }

  console.log("Fetching dealer stock...");

  const html = await fetchStockPage();
  const flight = flightText(html);

  console.log("===== STOCK DEBUG START =====");
  console.log("HTML length:", html.length);
  console.log("Flight length:", flight.length);

  for (const keyword of [
    "initialSnapshot",
    "normal",
    "mirage",
    "dealer",
    "stock",
    "fruits",
  ]) {
    console.log(
      `Keyword "${keyword}":`,
      html.toLowerCase().includes(keyword.toLowerCase()),
      "| Flight:",
      flight.toLowerCase().includes(keyword.toLowerCase())
    );
  }

  logAround(html, "initialSnapshot");
  logAround(flight, "normal");
  logAround(flight, "mirage");
  logAround(flight, "dealer");
  logAround(flight, "stock");
  logAround(flight, "fruits");

  console.log("===== STOCK DEBUG END =====");

  const snapshot =
    extractObject(flight, '"initialSnapshot"') ||
    extractObject(html, '"initialSnapshot"');

  if (!snapshot) {
    throw new Error(
      "initialSnapshot not found. Check STOCK DEBUG logs."
    );
  }

  console.log("Snapshot found.");
  console.log("Snapshot keys:", Object.keys(snapshot));

  if (!snapshot.normal || !snapshot.mirage) {
    throw new Error(
      "Normal or Mirage data is missing. Keys: " +
      Object.keys(snapshot).join(", ")
    );
  }

  const normal = normalizeFruits(
    snapshot.normal.fruits,
    "Normal"
  );

  const mirage = normalizeFruits(
    snapshot.mirage.fruits,
    "Mirage"
  );

  const result = {
    normal,
    mirage,
    stale: Boolean(snapshot.stale),
  };

  stockCache = result;
  stockCacheAt = Date.now();

  console.log("Dealer stock successfully extracted.");
  console.log("Normal fruits:", normal.join(", "));
  console.log("Mirage fruits:", mirage.join(", "));

  return result;
}
