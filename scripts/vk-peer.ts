/**
 * Поиск VK_NOTIFY_PEER_ID: `pnpm vk:peer`.
 *
 * Показывает недавние диалоги сообщества вместе с их peer_id — нужный впишите в .env.
 * Требует VK_COMMUNITY_TOKEN и VK_GROUP_ID. Токен и access-параметры не выводятся.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '@/infrastructure/config';
import { VkApi, VkApiError } from '@/infrastructure/vk';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(projectRoot, '.env');

if (existsSync(envPath)) {
  try {
    process.loadEnvFile(envPath);
  } catch {
    console.warn('Не удалось прочитать .env — проверьте синтаксис файла (строки вида ИМЯ=значение).');
  }
} else {
  console.log(`Файл .env не найден (${envPath}) — используются переменные окружения.`);
}

interface ConversationItem {
  conversation?: {
    peer?: { id?: number; type?: string; local_id?: number };
    chat_settings?: { title?: string };
  };
}
interface Profile {
  id?: number;
  first_name?: string;
  last_name?: string;
  screen_name?: string;
}
interface ConversationsResponse {
  count?: number;
  items?: ConversationItem[];
  profiles?: Profile[];
}

function explainError(error: unknown): string[] {
  if (!(error instanceof VkApiError)) {
    return [`Непредвиденная ошибка: ${error instanceof Error ? error.message : 'неизвестная'}`];
  }
  const lines = [error.message];
  switch (error.code) {
    case 5:
      lines.push('Токен недействителен. Перевыпустите ключ доступа в сообществе: Управление → Работа с API → Создать ключ.');
      break;
    case 15:
      lines.push('Доступ запрещён: у ключа нет права «Сообщения сообщества». Пересоздайте ключ с этим правом.');
      break;
    case 27:
      lines.push('Ключ группы неверен: убедитесь, что VK_COMMUNITY_TOKEN — это ключ доступа сообщества, а не пользователя.');
      break;
    case 100:
      lines.push('Неверные параметры: проверьте VK_GROUP_ID (числовой ID сообщества без минуса).');
      break;
    case 200:
      lines.push('Доступ к сообщениям запрещён: включите «Сообщения сообщества» и «Long Poll API» в настройках сообщества.');
      break;
    default:
      lines.push('Проверьте VK_COMMUNITY_TOKEN, VK_GROUP_ID и права ключа.');
  }
  return lines;
}

async function main(): Promise<number> {
  const config = loadConfig();

  console.log('Поиск VK_NOTIFY_PEER_ID');
  console.log(`  VK_COMMUNITY_TOKEN: ${config.vkCommunityToken ? 'задан' : 'не задан'}`);
  console.log(`  VK_GROUP_ID: ${config.vkGroupId ?? 'не задан'}`);
  console.log(`  VK_NOTIFY_PEER_ID: ${config.vkNotifyPeerId ?? 'не задан'}`);

  if (!config.vkCommunityToken || config.vkGroupId === null) {
    console.error('\nНужны VK_COMMUNITY_TOKEN и VK_GROUP_ID в .env. Добавьте их и повторите.');
    return 1;
  }

  const api = new VkApi({
    token: config.vkCommunityToken,
    apiVersion: config.vkApiVersion,
    timeoutMs: config.vkTimeoutMs,
  });

  try {
    const data = await api.call<ConversationsResponse>('messages.getConversations', {
      group_id: config.vkGroupId,
      count: 20,
      extended: 1,
    });
    const profiles = new Map((data.profiles ?? []).map((p) => [p.id, p]));
    const items = data.items ?? [];

    if (items.length === 0) {
      console.log('\nДиалогов пока нет. Напишите сообществу любое сообщение из нужного аккаунта (или в беседу) и повторите.');
      return 0;
    }

    console.log(`\nДиалоги сообщества (${items.length}):`);
    for (const item of items) {
      const peer = item.conversation?.peer;
      if (!peer?.id) continue;
      if (peer.type === 'chat') {
        const title = item.conversation?.chat_settings?.title ?? 'без названия';
        console.log(`  peer_id=${peer.id}  (беседа: ${title})`);
      } else {
        const profile = profiles.get(peer.id);
        const name =
          [profile?.first_name, profile?.last_name].filter(Boolean).join(' ') ||
          profile?.screen_name ||
          'без имени';
        console.log(`  peer_id=${peer.id}  (личный диалог: ${name})`);
      }
    }

    console.log('\nВпишите нужный peer_id в .env как VK_NOTIFY_PEER_ID и перезапустите сервер.');
    return 0;
  } catch (error) {
    console.error('\nНе удалось получить диалоги:');
    for (const line of explainError(error)) console.error(`  ${line}`);
    return 1;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(`Ошибка запуска: ${error instanceof Error ? error.message : 'неизвестная ошибка'}`);
    process.exitCode = 1;
  },
);
