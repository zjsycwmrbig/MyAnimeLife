import crypto from "node:crypto";
import net from "node:net";
import tls from "node:tls";

function assertNoHeaderBreak(value, label) {
  const text = String(value ?? "");
  if (/[\r\n\0]/u.test(text)) {
    throw new Error(`${label}包含非法换行或控制字符`);
  }
  return text.trim();
}

export function extractEmailAddress(raw, label = "邮箱地址") {
  const text = assertNoHeaderBreak(raw, label);
  const angleMatch = text.match(/<([^<>]+)>/u);
  const address = (angleMatch ? angleMatch[1] : text).trim();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(address)) {
    throw new Error(`${label}格式无效: ${text || "(空)"}`);
  }
  return address;
}

export function parseRecipientList(raw) {
  const parts = String(raw ?? "")
    .split(/[,;，；\n]+/u)
    .map((item) => item.trim())
    .filter(Boolean);
  const seen = new Set();
  const recipients = [];
  for (const part of parts) {
    const address = extractEmailAddress(part, "收件邮箱");
    const key = address.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      recipients.push({ raw: part, address });
    }
  }
  if (!recipients.length) {
    throw new Error("收件邮箱不能为空");
  }
  return recipients;
}

export function encodeMimeWord(value) {
  const text = assertNoHeaderBreak(value, "邮件头");
  if (!text || /^[\x20-\x7E]+$/u.test(text)) {
    return text;
  }
  return `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;
}

export function formatAddressHeader(raw, label = "邮箱地址") {
  const text = assertNoHeaderBreak(raw, label);
  const address = extractEmailAddress(text, label);
  const angleMatch = text.match(/^(.*?)<[^<>]+>$/u);
  const displayName = angleMatch
    ? angleMatch[1].trim().replace(/^"(.*)"$/u, "$1").trim()
    : "";
  if (!displayName) {
    return `<${address}>`;
  }
  if (/^[A-Za-z0-9 ._-]+$/u.test(displayName)) {
    return `${displayName} <${address}>`;
  }
  return `${encodeMimeWord(displayName)} <${address}>`;
}

function wrapBase64(text) {
  const encoded = Buffer.from(String(text ?? ""), "utf8").toString("base64");
  const lines = [];
  for (let offset = 0; offset < encoded.length; offset += 76) {
    lines.push(encoded.slice(offset, offset + 76));
  }
  return lines.join("\r\n");
}

function dotStuff(message) {
  return message.replace(/\r\n\./gu, "\r\n..");
}

export function buildMimeMessage({
  from,
  to,
  subject,
  text,
  html,
  date = new Date(),
}) {
  const fromAddress = extractEmailAddress(from, "发件邮箱");
  const recipients = Array.isArray(to) ? to : parseRecipientList(to);
  const domain = fromAddress.split("@")[1] || "localhost";
  const boundary = `mal-${crypto.randomBytes(12).toString("hex")}`;
  const messageId = `<${Date.now()}.${crypto.randomBytes(8).toString("hex")}@${domain}>`;
  const headers = [
    `From: ${formatAddressHeader(from, "发件邮箱")}`,
    `To: ${recipients.map((item) => formatAddressHeader(item.raw ?? item, "收件邮箱")).join(", ")}`,
    `Subject: ${encodeMimeWord(subject)}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
    "Auto-Submitted: auto-generated",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const body = [
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(text),
    "",
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(html),
    "",
    `--${boundary}--`,
    "",
  ];
  return `${headers.join("\r\n")}\r\n\r\n${body.join("\r\n")}`;
}

function createLineReader(socket) {
  let buffer = "";
  let lines = [];
  let waiting = null;
  let failure = null;

  const flush = () => {
    if (!waiting) {
      return;
    }
    if (failure) {
      const { reject } = waiting;
      waiting = null;
      reject(failure);
      return;
    }
    while (lines.length) {
      const line = lines.shift();
      waiting.collected.push(line);
      const match = line.match(/^(\d{3})([ -])(.*)$/u);
      if (match && match[2] === " ") {
        const { resolve, collected } = waiting;
        waiting = null;
        resolve({
          code: Number.parseInt(match[1], 10),
          lines: collected,
          message: collected.join(" | "),
        });
        return;
      }
    }
  };

  const onData = (chunk) => {
    buffer += chunk.toString("utf8");
    let index = buffer.indexOf("\r\n");
    while (index !== -1) {
      lines.push(buffer.slice(0, index));
      buffer = buffer.slice(index + 2);
      index = buffer.indexOf("\r\n");
    }
    flush();
  };

  const onError = (error) => {
    failure = error;
    flush();
  };

  const onClose = () => {
    if (!failure) {
      failure = new Error("SMTP 连接意外断开");
    }
    flush();
  };

  const onTimeout = () => {
    failure = new Error("SMTP 连接超时");
    socket.destroy(failure);
    flush();
  };

  socket.on("data", onData);
  socket.on("error", onError);
  socket.on("close", onClose);
  socket.on("timeout", onTimeout);

  return {
    readResponse() {
      return new Promise((resolve, reject) => {
        if (waiting) {
          reject(new Error("并发读取 SMTP 响应不被支持"));
          return;
        }
        waiting = { resolve, reject, collected: [] };
        flush();
      });
    },
    detach() {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
      socket.off("timeout", onTimeout);
    },
  };
}

function writeRaw(socket, payload) {
  return new Promise((resolve, reject) => {
    socket.write(payload, "utf8", (error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

function expectCode(response, expectedCodes, stage) {
  if (!expectedCodes.includes(response.code)) {
    throw new Error(`SMTP ${stage} 失败（${response.code}）：${response.message}`);
  }
  return response;
}

function openSocket({ host, port, secure, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: host, rejectUnauthorized: true })
      : net.createConnection({ host, port });
    const onError = (error) => {
      socket.destroy();
      reject(error);
    };
    socket.setTimeout(timeoutMs);
    socket.once("error", onError);
    socket.once(secure ? "secureConnect" : "connect", () => {
      socket.off("error", onError);
      resolve(socket);
    });
    socket.once("timeout", () => {
      const error = new Error("SMTP 连接超时");
      socket.destroy(error);
      reject(error);
    });
  });
}

function upgradeToTls(socket, host, timeoutMs) {
  return new Promise((resolve, reject) => {
    const secureSocket = tls.connect({
      socket,
      servername: host,
      rejectUnauthorized: true,
    });
    const onError = (error) => {
      secureSocket.destroy();
      reject(error);
    };
    secureSocket.setTimeout(timeoutMs);
    secureSocket.once("error", onError);
    secureSocket.once("secureConnect", () => {
      secureSocket.off("error", onError);
      resolve(secureSocket);
    });
  });
}

export async function sendSmtpMail({
  host,
  port = 465,
  secure,
  requireTls = true,
  user,
  pass,
  from,
  to,
  subject,
  text,
  html,
  timeoutMs = 20000,
}) {
  const cleanHost = assertNoHeaderBreak(host, "SMTP 服务器");
  if (!cleanHost) {
    throw new Error("缺少 SMTP_HOST 配置");
  }
  const numericPort = Number.parseInt(String(port), 10);
  if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
    throw new Error(`SMTP_PORT 无效: ${port}`);
  }
  const useImplicitTls = secure === undefined ? numericPort === 465 : Boolean(secure);
  const cleanUser = assertNoHeaderBreak(user, "SMTP 账号");
  const rawPass = String(pass ?? "");
  if (!cleanUser || !rawPass) {
    throw new Error("缺少 SMTP_USER 或 SMTP_PASS 配置");
  }
  const senderHeader = from || cleanUser;
  const senderAddress = extractEmailAddress(senderHeader, "发件邮箱");
  const recipients = parseRecipientList(to);
  const mimeMessage = buildMimeMessage({
    from: senderHeader,
    to: recipients,
    subject,
    text,
    html,
  });

  let socket = await openSocket({
    host: cleanHost,
    port: numericPort,
    secure: useImplicitTls,
    timeoutMs,
  });
  let reader = createLineReader(socket);

  const command = async (line, expectedCodes, stage) => {
    await writeRaw(socket, `${line}\r\n`);
    return expectCode(await reader.readResponse(), expectedCodes, stage);
  };

  try {
    expectCode(await reader.readResponse(), [220], "握手");
    let ehlo = await command("EHLO myanimelife.local", [250], "EHLO");
    const capabilities = () => ehlo.lines.join("\n").toUpperCase();

    if (!useImplicitTls && capabilities().includes("STARTTLS")) {
      await command("STARTTLS", [220], "STARTTLS");
      reader.detach();
      socket = await upgradeToTls(socket, cleanHost, timeoutMs);
      reader = createLineReader(socket);
      ehlo = await command("EHLO myanimelife.local", [250], "EHLO(TLS)");
    } else if (!useImplicitTls && requireTls) {
      throw new Error("SMTP 服务器不支持 STARTTLS，已中止明文认证");
    }

    const caps = capabilities();
    if (caps.includes("AUTH") && caps.includes("PLAIN") && !caps.includes("LOGIN")) {
      const token = Buffer.from(`\0${cleanUser}\0${rawPass}`, "utf8").toString(
        "base64",
      );
      await command(`AUTH PLAIN ${token}`, [235], "身份认证");
    } else {
      await command("AUTH LOGIN", [334], "身份认证");
      await command(
        Buffer.from(cleanUser, "utf8").toString("base64"),
        [334],
        "账号校验",
      );
      await command(
        Buffer.from(rawPass, "utf8").toString("base64"),
        [235],
        "密码或授权码校验",
      );
    }

    await command(`MAIL FROM:<${senderAddress}>`, [250], "发件人设置");
    for (const recipient of recipients) {
      await command(`RCPT TO:<${recipient.address}>`, [250, 251], "收件人设置");
    }
    await command("DATA", [354], "开始发送正文");
    await writeRaw(socket, `${dotStuff(mimeMessage)}\r\n.\r\n`);
    const accepted = expectCode(await reader.readResponse(), [250], "投递确认");
    try {
      await command("QUIT", [221, 250], "断开连接");
    } catch {
      // Ignore benign close race after 250 acceptance.
    }
    return {
      accepted: recipients.map((item) => item.address),
      response: accepted.message,
    };
  } catch (error) {
    const safeMessage = String(error?.message ?? error).split(rawPass).join("***");
    throw new Error(safeMessage);
  } finally {
    reader.detach();
    socket.destroy();
  }
}
