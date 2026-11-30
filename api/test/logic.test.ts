import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanName, contentDisposition, formatBytes, groupsFromClaim, inlineContentType, previewKind, uniqueName } from '../src/logic.js';

test('cleanName: 空白を整え、使えない文字は断る', () => {
  assert.equal(cleanName('  資料   2026 '), '資料 2026');
  assert.throws(() => cleanName(''), /名前/);
  assert.throws(() => cleanName('a/b'));
  assert.throws(() => cleanName('a\u0000'));
  assert.throws(() => cleanName('..'));
  assert.throws(() => cleanName('x'.repeat(121)));
});

test('uniqueName: 拡張子の前に番号を付ける', () => {
  assert.equal(uniqueName('a.txt', []), 'a.txt');
  assert.equal(uniqueName('a.txt', ['A.TXT']), 'a (2).txt');
  assert.equal(uniqueName('a.txt', ['a.txt', 'a (2).txt']), 'a (3).txt');
  assert.equal(uniqueName('フォルダ', ['フォルダ']), 'フォルダ (2)');
  assert.equal(uniqueName('.env', ['.env']), '.env (2)');
});

test('previewKind / inlineContentType: SVG と HTML は文字として表示する', () => {
  assert.equal(previewKind('a.JPG'), 'image');
  assert.equal(previewKind('a.pdf'), 'pdf');
  assert.equal(previewKind('a.svg'), 'text');
  assert.equal(inlineContentType('a.html'), 'text/plain; charset=utf-8');
  assert.equal(previewKind('a.docx'), null);
  assert.equal(inlineContentType('a.docx'), undefined);
});

test('contentDisposition: 日本語のファイル名', () => {
  assert.equal(contentDisposition('資料 "1".pdf', false), `attachment; filename="__ _1_.pdf"; filename*=UTF-8''%E8%B3%87%E6%96%99%20%221%22.pdf`);
});

test('formatBytes', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(300 * 1024 ** 2), '300 MB');
});

test('groupsFromClaim', () => {
  assert.deepEqual(groupsFromClaim('[admin app-w-share]'), ['admin', 'app-w-share']);
  assert.deepEqual(groupsFromClaim(['a']), ['a']);
  assert.deepEqual(groupsFromClaim(undefined), []);
});
