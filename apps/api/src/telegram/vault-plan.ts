/**
 * The vault's topic map.
 *
 * The vault is a private Telegram forum that keeps one protected copy of every
 * cleaned course/resource file, so the bot's DM stays quiet and a source post
 * can disappear without taking the file with it.
 *
 * Topics mirror the catalogue's **shelves**, not its raw category rows. The
 * catalogue has three AI categories, a `Books` tree and an `Ethiopian` tree;
 * copying every row would make fourteen near-duplicate topics. The plan below
 * keeps one topic per shelf a reader would recognise, plus `Unsorted` for rows
 * that have no category yet.
 *
 * This file is the single source of truth for the setup script, the API's
 * routing and the re-vault migration. Changing a key is safe; changing a
 * title only renames a topic, and a missing thread id falls back to General.
 */

export type VaultTopicKey =
  | 'start'
  | 'ai'
  | 'genai'
  | 'data'
  | 'programming'
  | 'web'
  | 'mobile'
  | 'devops'
  | 'design'
  | 'business'
  | 'quran'
  | 'books'
  | 'ethiopian'
  | 'unsorted';

export interface VaultTopicSpec {
  key: VaultTopicKey;
  /** Title shown in Telegram. Emoji first so the topic list scans quickly. */
  title: string;
  /** One of Telegram's six forum-topic colours. */
  color: number;
  /** Why this shelf exists; printed by the setup script, not sent to Telegram. */
  purpose: string;
}

/** Telegram's fixed forum-topic palette. */
export const TOPIC_COLORS = {
  blue: 0x6fb9f0,
  yellow: 0xffd67e,
  purple: 0xcb86db,
  green: 0x8eee98,
  pink: 0xff93b2,
  red: 0xfb6f5f,
} as const;

/**
 * Order matters: it is the order the setup script creates topics in, and the
 * tie-break when a course sits on more than one shelf. Specific shelves come
 * before broad ones, so `Web Development` wins over `Programming` and
 * `Gen AI` wins over `AI & Machine Learning`.
 */
export const VAULT_TOPICS: VaultTopicSpec[] = [
  {
    key: 'start',
    title: '📌 Start Here',
    color: TOPIC_COLORS.yellow,
    purpose: 'Pinned guide, naming rules and links back to the catalogue.',
  },
  {
    key: 'ai',
    title: '🤖 AI & Machine Learning',
    color: TOPIC_COLORS.blue,
    purpose: 'AI, machine learning and applied-intelligence courses.',
  },
  {
    key: 'genai',
    title: '✨ Gen AI',
    color: TOPIC_COLORS.purple,
    purpose: 'Generative AI, LLM apps and prompt-engineering material.',
  },
  {
    key: 'data',
    title: '📊 Data Science',
    color: TOPIC_COLORS.green,
    purpose: 'Data analysis, statistics and data-engineering courses.',
  },
  {
    key: 'programming',
    title: '💻 Programming',
    color: TOPIC_COLORS.yellow,
    purpose: 'Languages, algorithms and general software engineering.',
  },
  {
    key: 'web',
    title: '🌐 Web Development',
    color: TOPIC_COLORS.blue,
    purpose: 'Frontend, backend and full-stack web courses and notes.',
  },
  {
    key: 'mobile',
    title: '📱 Mobile Development',
    color: TOPIC_COLORS.green,
    purpose: 'Android, iOS, Flutter and React Native material.',
  },
  {
    key: 'devops',
    title: '☁️ DevOps & Networking',
    color: TOPIC_COLORS.blue,
    purpose: 'Cloud, containers, CI/CD, servers and networking.',
  },
  {
    key: 'design',
    title: '🎨 Design',
    color: TOPIC_COLORS.pink,
    purpose: 'UI/UX, graphic design and product-design resources.',
  },
  {
    key: 'business',
    title: '💼 Business',
    color: TOPIC_COLORS.red,
    purpose: 'Business, marketing, product and freelancing material.',
  },
  {
    key: 'quran',
    title: '📿 Quran & Tafseer',
    color: TOPIC_COLORS.green,
    purpose: 'Quran recitation and tafseer audio.',
  },
  {
    key: 'books',
    title: '📖 Books & Notes',
    color: TOPIC_COLORS.yellow,
    purpose: 'Books, cheat-sheets, roadmaps and study notes.',
  },
  {
    key: 'ethiopian',
    title: '🎓 Ethiopian Curriculum',
    color: TOPIC_COLORS.red,
    purpose: 'Freshman, university and engineering material for Ethiopian campuses.',
  },
  {
    key: 'unsorted',
    title: '🗂 Unsorted',
    color: TOPIC_COLORS.blue,
    purpose: 'Files whose course/resource has no category yet.',
  },
];

export const VAULT_TOPIC_BY_KEY: Record<VaultTopicKey, VaultTopicSpec> =
  Object.fromEntries(VAULT_TOPICS.map((topic) => [topic.key, topic])) as Record<
    VaultTopicKey,
    VaultTopicSpec
  >;

/**
 * Catalogue slug → shelf. Child categories inherit their tree's shelf, so a
 * future `books-poetry` row only needs one line here (or none, if it starts
 * with `books-`). Unknown slugs fall through to `Unsorted`.
 */
const TOPIC_BY_SLUG: Record<string, VaultTopicKey> = {
  'ai-machine-learning': 'ai',
  'artificial-intelligence': 'ai',
  'gen-ai': 'genai',
  'data-science': 'data',
  programming: 'programming',
  'web-development': 'web',
  'mobile-development': 'mobile',
  'devops-cloud': 'devops',
  networking: 'devops',
  design: 'design',
  business: 'business',
  'quran-tafseer': 'quran',
  books: 'books',
  ethiopian: 'ethiopian',
};

/** Specific shelves before broad ones; also the order used by the API. */
const SELECTION_ORDER: VaultTopicKey[] = [
  'web',
  'mobile',
  'genai',
  'data',
  'devops',
  'design',
  'business',
  'quran',
  'books',
  'ethiopian',
  'ai',
  'programming',
  'unsorted',
];

/** Resolve a category slug, including its parent, to a shelf. */
export function vaultTopicForSlug(
  slug: string | null | undefined,
): VaultTopicKey | null {
  if (!slug) return null;
  const normalised = slug.trim().toLowerCase();
  const exact = TOPIC_BY_SLUG[normalised];
  if (exact) return exact;
  if (normalised.startsWith('books-')) return 'books';
  if (normalised.startsWith('ethiopian-')) return 'ethiopian';
  return null;
}

/**
 * Pick one shelf for a course/resource. `slugs` may contain the category and
 * its parent; duplicates are harmless.
 */
export function vaultTopicForSlugs(
  slugs: Array<string | null | undefined>,
): VaultTopicKey {
  const mapped = new Set<VaultTopicKey>();
  for (const slug of slugs) {
    const key = vaultTopicForSlug(slug);
    if (key) mapped.add(key);
  }
  for (const key of SELECTION_ORDER) {
    if (mapped.has(key)) return key;
  }
  return 'unsorted';
}
