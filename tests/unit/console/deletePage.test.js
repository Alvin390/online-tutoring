// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { pageHtml } from '../../../console/page.js';

/**
 * 016Fixes / 08 — the delete screen in the page: "Delete permanently" stays
 * disabled until the slug is typed exactly and a password is entered (and,
 * for the pilot, the extra box is ticked). The password itself is checked by
 * the server (suspendDelete.test.js).
 */

const SCHOOLS = [
  { id: 'h1', name: 'Hill School', url: 'https://hill.example', slug: 'hill', status: 'ready', contact: {}, pilot: false },
  { id: 'p1', name: 'Pilot', url: 'https://online-tutoring.alvinkariuki07.workers.dev', slug: 'pilot', status: 'ready', contact: {}, pilot: true },
];

async function loadPage() {
  const html = pageHtml('n');
  document.documentElement.innerHTML = html.slice(html.indexOf('<head>'), html.lastIndexOf('</html>'));
  vi.stubGlobal('fetch', vi.fn(async (path) => {
    const body = path === '/api/registry' ? { schools: SCHOOLS } : path === '/api/schools' ? { rows: [], checkedAt: 0 } : path === '/api/relay' ? { entries: [] } : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  const script = html.slice(html.indexOf('<script'), html.lastIndexOf('</script>')).replace(/^<script[^>]*>/, '');
  new Function(script)(); // eslint-disable-line no-new-func
  await new Promise((r) => setTimeout(r, 20));
}
const $ = (id) => document.getElementById(id);
const type = (id, value) => { $(id).value = value; $(id).dispatchEvent(new Event('input')); };
const deleteButtonOf = (name) => [...[...document.querySelectorAll('#registry li')].find((li) => li.textContent.startsWith(name)).querySelectorAll('button')].find((b) => b.textContent.startsWith('Delete'));

beforeEach(loadPage);

describe('the delete screen', () => {
  it('disabled until the slug is exact and a password is typed', () => {
    deleteButtonOf('Hill School').click();
    expect($('delete-form').hidden).toBe(false);
    expect($('d-pilot-row').hidden).toBe(true);
    expect($('d-go').disabled).toBe(true);
    type('d-slug', 'Hill');
    type('d-pass', 'something');
    expect($('d-go').disabled).toBe(true);
    type('d-slug', 'hill');
    expect($('d-go').disabled).toBe(false);
    type('d-pass', '');
    expect($('d-go').disabled).toBe(true);
  });

  it('the pilot also needs "This is the pilot school"', () => {
    deleteButtonOf('Pilot').click();
    expect($('d-pilot-row').hidden).toBe(false);
    type('d-slug', 'pilot');
    type('d-pass', 'something');
    expect($('d-go').disabled).toBe(true);
    $('d-pilot').checked = true;
    $('d-pilot').dispatchEvent(new Event('change'));
    expect($('d-go').disabled).toBe(false);
  });
});
