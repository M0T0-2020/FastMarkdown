import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compareMetadata, displayMetadata, displayModifiedTime} from '../src/metadata.ts';
test('metadata sorts numeric scores numerically, including numeric strings', () => {
  assert.deepEqual([10, '1.4000', 2, 1].sort((a,b) => compareMetadata(a,b)), [1,'1.4000',2,10]);
});
test('publish_date sorts chronologically and missing values remain last in either direction', () => {
  const values = [undefined,'2026-11-07',null,'2025-01-02',''];
  assert.deepEqual([...values].sort((a,b) => compareMetadata(a,b,true)).slice(0,2), ['2026-11-07','2025-01-02']);
  assert.equal(compareMetadata(null,'2026-11-07',true),1);
  assert.equal(compareMetadata(null,'2026-11-07',false),1);
});
test('nested YAML values and false are preserved', () => {
  assert.equal(displayMetadata(false),'false');
  assert.equal(displayMetadata({tags:['a','b']}),'{"tags":["a","b"]}');
  assert.equal(displayMetadata(0),'0');
});

test('modified time uses Unix seconds and local calendar fields', () => {
  const date = new Date(2026, 10, 7, 19, 36);
  assert.equal(displayModifiedTime(date.getTime() / 1000), '2026/11/07 19:36');
  assert.equal(displayModifiedTime(NaN), '');
});
