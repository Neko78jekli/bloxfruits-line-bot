import http from "node:http";
import crypto from "node:crypto";

const PORT = process.env.PORT || 3000;
const SECRET = process.env.LINE_CHANNEL_SECRET;
const TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN;

const server = http.createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/webhook") {
    res.writeHead(200);
    return res.end("Blox Fruits Bot is running!");
  }

  let body = "";
  for await (const chunk of req) body += chunk;

  const signature = req.headers["x-line-signature"];

  if (!SECRET || !TOKEN || !signature) {
    res.writeHead(401);
    return res.end("Unauthorized");
  }

  const expected = crypto
    .createHmac("sha256", SECRET)
    .update(body)
    .digest("base64");

  if (
    signature.length !== expected.length ||
    !crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expected)
    )
  ) {
    res.writeHead(401);
    return res.end("Invalid signature");
  }

  const data = JSON.parse(body);

  for (const event of data.events || []) {
    if (event.source?.type === "group" && event.replyToken) {
      await fetch("https://api.line.me/v2/bot/message/reply", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKEN}`
        },
        body: JSON.stringify({
          replyToken: event.replyToken,
          messages: [{
            type: "text",
            text: "Blox Fruits Botに接続できたよ！価値通知の準備中です。"
          }]
        })
      });
    }
  }

  res.writeHead(200);
  res.end("OK");
});

server.listen(PORT, () => {
  console.log(`Bot running on port ${PORT}`);
});
