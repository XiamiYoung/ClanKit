/** Names of enabled messaging platforms that have no allowed user, and so would answer nobody. */
export function platformsMissingAllowedUsers(im) {
  const platforms = [
    ['Telegram', im?.telegram],
    ['WhatsApp', im?.whatsapp],
    ['Feishu', im?.feishu],
    // Teams limited to the owner's own chat admits nobody else, so it needs no list
    ['Microsoft Teams', im?.teams?.selfOnly === false ? im.teams : null],
  ]
  return platforms.filter(([, cfg]) => cfg?.enabled && !cfg.allowedUsers?.length).map(([name]) => name)
}
