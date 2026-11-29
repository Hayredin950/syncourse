import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  VAULT_TOPIC_BY_KEY,
  VAULT_TOPICS,
  vaultTopicForSlug,
  vaultTopicForSlugs,
  vaultTopicForTitle,
  type VaultTopicKey,
} from './vault-plan';

test('every topic key has a title and a distinct thread slot', () => {
  for (const topic of VAULT_TOPICS) {
    assert.ok(topic.title.trim().length > 0, `${topic.key} has no title`);
    assert.equal(VAULT_TOPIC_BY_KEY[topic.key].title, topic.title);
  }
  const titles = VAULT_TOPICS.map((topic) => topic.title);
  assert.equal(new Set(titles).size, titles.length, 'duplicate topic titles');
});

test('category slugs map to the shelf a reader expects', () => {
  const cases: Array<[string, VaultTopicKey]> = [
    ['ai-machine-learning', 'ai'],
    ['artificial-intelligence', 'ai'],
    ['gen-ai', 'genai'],
    ['data-science', 'data'],
    ['programming', 'programming'],
    ['web-development', 'web'],
    ['mobile-development', 'mobile'],
    ['devops-cloud', 'devops'],
    ['networking', 'devops'],
    ['design', 'design'],
    ['business', 'business'],
    ['quran-tafseer', 'quran'],
    ['books', 'books'],
    ['books-computer-science', 'books'],
    ['ethiopian', 'ethiopian'],
    ['ethiopian-freshman-year-1', 'ethiopian'],
    ['cybersecurity', 'cybersecurity'],
    ['ethical-hacking', 'cybersecurity'],
    ['engineering', 'engineering'],
    ['autocad', 'engineering'],
    ['solidworks', 'engineering'],
  ];
  for (const [slug, key] of cases) {
    assert.equal(vaultTopicForSlug(slug), key, slug);
  }
  assert.equal(vaultTopicForSlug(null), null);
  assert.equal(vaultTopicForSlug('not-a-real-slug'), null);
});

test('an uncategorised title still finds a shelf', () => {
  const cases: Array<[string, VaultTopicKey]> = [
    ['Complete Ethical Hacking Bootcamp', 'cybersecurity'],
    ['Learn Ethical Hacking From Scratch', 'cybersecurity'],
    ['🔗  RAG, AI Agents and Generative AI with Python and OpenAI 2025', 'genai'],
    ['AutoCAD 2025 Essential Training', 'engineering'],
    ['SOLIDWORKS 2024 Essential Training', 'engineering'],
    ['Autodesk Civil 3D 2020 Essential Training', 'engineering'],
    ['The Ultimate C++ Series 🔥', 'programming'],
    ['The Ultimate Django Series 🔥', 'web'],
    ['Xamarin Forms: Build Native Mobile Apps with C#', 'mobile'],
    ['Machine Learning A-Z', 'ai'],
    ['Complete SQL Mastery', 'data'],
  ];
  for (const [title, key] of cases) {
    assert.equal(vaultTopicForTitle(title), key, title);
  }
  assert.equal(vaultTopicForTitle(''), null);
  assert.equal(vaultTopicForTitle(null), null);
});

test('a broad category yields to a specific title', () => {
  // The catalogue files many unrelated courses under Programming and Design.
  assert.equal(
    vaultTopicForSlugs(['programming'], 'Complete Ethical Hacking Bootcamp'),
    'cybersecurity',
  );
  assert.equal(
    vaultTopicForSlugs(['design'], 'SOLIDWORKS 2024 Essential Training'),
    'engineering',
  );
  assert.equal(
    vaultTopicForSlugs(['programming'], '🔗  RAG, AI Agents and Generative AI'),
    'genai',
  );
  // A genuinely programming title stays on its shelf.
  assert.equal(vaultTopicForSlugs(['programming'], 'The Ultimate C++ Series'), 'programming');
  // An exact category always wins over the title heuristic.
  assert.equal(
    vaultTopicForSlugs(['quran-tafseer'], 'Complete Ethical Hacking Bootcamp'),
    'quran',
  );
});

test('nothing is ever lost: unknown input falls back to Unsorted', () => {
  assert.equal(vaultTopicForSlugs([]), 'unsorted');
  assert.equal(vaultTopicForSlugs([null, undefined]), 'unsorted');
  assert.equal(vaultTopicForSlugs(['made-up-slug'], 'A title with no signal'), 'unsorted');
});
