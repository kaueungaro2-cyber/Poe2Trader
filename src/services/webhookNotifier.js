/**
 * Native Desktop Notification & Optional Discord / Telegram Webhook Dispatcher
 *
 * Strictly outbound alert messages configured explicitly by the user.
 */

const { Notification } = require('electron');
const path = require('path');

function sendDesktopNotification(title, body) {
  try {
    if (!Notification.isSupported()) return false;
    const n = new Notification({
      title: title || 'ExileVault — PoE 2 Alerta',
      body: body || '',
      icon: path.join(__dirname, '../../assets/icon.png'),
      silent: false,
    });
    n.show();
    return true;
  } catch {
    return false;
  }
}

async function sendDiscordWebhook(webhookUrl, title, description, colorHex = 0xd4af37) {
  if (!webhookUrl || !/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//i.test(webhookUrl.trim())) {
    return { ok: false, error: 'URL de Webhook do Discord inválida' };
  }
  try {
    const res = await fetch(webhookUrl.trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'ExileVault PoE 2',
        embeds: [
          {
            title,
            description,
            color: colorHex,
            timestamp: new Date().toISOString(),
            footer: { text: 'ExileVault v3 • GGG-Legal Read-Only Overlay' },
          },
        ],
      }),
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function sendTelegramWebhook(botToken, chatId, text) {
  if (!botToken || !chatId) {
    return { ok: false, error: 'Informe o Bot Token e Chat ID do Telegram' };
  }
  try {
    const url = `https://api.telegram.org/bot${encodeURIComponent(botToken.trim())}/sendMessage`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId.trim(),
        text,
        parse_mode: 'Markdown',
      }),
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function dispatchAlert(alertCfg, { title, body }) {
  const results = { desktop: false, discord: null, telegram: null };
  if (alertCfg?.desktopNotifications !== false) {
    results.desktop = sendDesktopNotification(title, body);
  }
  if (alertCfg?.discordWebhook) {
    results.discord = await sendDiscordWebhook(alertCfg.discordWebhook, title, body);
  }
  if (alertCfg?.telegramBotToken && alertCfg?.telegramChatId) {
    results.telegram = await sendTelegramWebhook(
      alertCfg.telegramBotToken,
      alertCfg.telegramChatId,
      `*${title}*\n${body}`
    );
  }
  return results;
}

module.exports = {
  sendDesktopNotification,
  sendDiscordWebhook,
  sendTelegramWebhook,
  dispatchAlert,
};
