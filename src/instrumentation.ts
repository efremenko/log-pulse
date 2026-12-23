/**
 * Точка входа серверных задач Next.js.
 * Если заданы VK_COMMUNITY_TOKEN, VK_GROUP_ID и VK_NOTIFY_PEER_ID,
 * запускаем ВК-бота (Bots Long Poll), который присылает отчёты о генерациях.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { loadConfig } = await import('./infrastructure/config');
  const { createLogger } = await import('./infrastructure/logger');
  const { startVkBot } = await import('./infrastructure/vk-bot');

  const config = loadConfig();
  if (!config.vkEnabled) return;
  const logger = createLogger();
  startVkBot(config, logger);
}
