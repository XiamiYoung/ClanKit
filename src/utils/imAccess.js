/** Names of enabled messaging platforms that have no allowed user, and so would answer nobody. */
export function platformsMissingAllowedUsers(im) {
  const platforms = [
    ['Telegram', im?.telegram],
    // Limited to the owner's own chat, a platform admits nobody else, so it needs no list
    ['WhatsApp', im?.whatsapp?.selfOnly === false ? im.whatsapp : null],
    ['Feishu', im?.feishu],
    ['Microsoft Teams', im?.teams?.selfOnly === false ? im.teams : null],
  ]
  return platforms.filter(([, cfg]) => cfg?.enabled && !cfg.allowedUsers?.length).map(([name]) => name)
}
