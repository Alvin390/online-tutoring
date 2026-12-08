// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { pageHtml } from '../../../console/page.js';

/** The console's list of schools: a row each, with real buttons for what that school allows; one panel at a time. */
const base = { contact: {}, status: 'ready', pilot: false };
const SCHOOLS = [
  { ...base, id: 'p', name: 'Pilot School', url: 'https://pilot.example', slug: 'pilot', workerName: 'online-tutoring', pilot: true },
  { ...base, id: 'a', name: 'Hill School', url: 'https://hill.example', slug: 'hill', workerName: 'hill' },
  { ...base, id: 'b', name: 'New One', url: 'https://new.example', slug: 'new', workerName: 'new', status: 'provisioning' },
  { ...base, id: 'c', name: 'Closed One', url: 'https://closed.example', slug: 'closed', workerName: 'closed', status: 'suspended' },
];
const row = (name) => [...document.querySelectorAll('#registry li')].find((li) => li.textContent.startsWith(name));
const buttons = (name) => [...row(name).querySelectorAll('button')].map((b) => b.textContent);
const press = async (name, text) => { [...row(name).querySelectorAll('button')].find((b) => b.textContent === text).click(); await new Promise((r) => setTimeout(r, 10)); };
const open = () => ['edit-form', 'logins-form', 'suspend-form', 'delete-form'].filter((f) => !document.getElementById(f).hidden);
let posts; let answer;

beforeEach(async () => {
  posts = []; answer = true;
  vi.stubGlobal('confirm', () => answer);
  vi.stubGlobal('fetch', vi.fn(async (path, init) => {
    if (init?.method === 'POST') posts.push([path, JSON.parse(init.body)]);
    const body = path === '/api/registry' ? { schools: SCHOOLS } : path === '/api/schools' ? { rows: [], checkedAt: 0 } : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  const html = pageHtml('n');
  document.documentElement.innerHTML = html.slice(html.indexOf('<head>'), html.lastIndexOf('</html>'));
  new Function(html.slice(html.indexOf('<script'), html.lastIndexOf('</script>')).replace(/^<script[^>]*>/, ''))(); // eslint-disable-line no-new-func
  await new Promise((r) => setTimeout(r, 20));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('the list of schools', () => {
  it('a row each, with the buttons that school allows', () => {
    expect(document.querySelectorAll('#registry li')).toHaveLength(4);
    expect(buttons('Pilot School')).toEqual(['Edit', 'Logins', 'Suspend', 'Remove from list', 'Delete…']);
    expect(buttons('Hill School')).toEqual(['Edit', 'Logins', 'Roll back', 'Suspend', 'Remove from list', 'Delete…']);
    expect(buttons('New One')).toEqual(['Finish setup', 'Edit', 'Logins', 'Suspend', 'Remove from list', 'Delete…']);
    expect(buttons('Closed One')).toContain('Reactivate');
    expect(row('Pilot School').textContent).toContain('Pilot');
    expect(row('Hill School').querySelector('a').href).toBe('https://hill.example/');
    expect(document.querySelectorAll('#registry button.link')).toHaveLength(0);
  });

  it('one panel at a time, for the school that was pressed', async () => {
    await press('Hill School', 'Edit'); expect(open()).toEqual(['edit-form']);
    expect(document.getElementById('edit-title').textContent).toBe('Edit Hill School');
    await press('Closed One', 'Delete…'); expect(open()).toEqual(['delete-form']);
    expect(document.getElementById('delete-title').textContent).toBe('Delete Closed One');
    await press('Hill School', 'Logins'); expect(open()).toEqual(['logins-form']);
    await press('Hill School', 'Suspend'); expect(open()).toEqual(['suspend-form']);
  });

  it('a double click sends one request (roll back, delete)', async () => {
    const roll = [...row('Hill School').querySelectorAll('button')].find((b) => b.textContent === 'Roll back');
    roll.click(); roll.click(); await new Promise((r) => setTimeout(r, 20));
    expect(posts.filter(([p]) => p === '/api/fleet')).toHaveLength(1);
    await press('Hill School', 'Delete…');
    for (const [id, v] of [['d-slug', 'hill'], ['d-pass', 'pw']]) { document.getElementById(id).value = v; document.getElementById(id).dispatchEvent(new Event('input')); }
    for (let i = 0; i < 2; i += 1) document.getElementById('delete-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect(posts.filter(([p]) => p === '/api/delete')).toHaveLength(1);
  });

  it('"Remove from list" and "Roll back" ask first', async () => {
    answer = false;
    await press('Hill School', 'Remove from list'); await press('Hill School', 'Roll back'); expect(posts).toEqual([]);
    answer = true;
    await press('Hill School', 'Remove from list'); expect(posts).toEqual([['/api/registry', { action: 'remove', id: 'a' }]]);
    await press('Hill School', 'Roll back'); expect(posts.at(-1)).toEqual(['/api/fleet', { action: 'rollback', id: 'a' }]);
  });
});
