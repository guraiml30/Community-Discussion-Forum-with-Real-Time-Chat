import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildTree, dmKey, excerpt, extractMentions, hotScore, signPath, slugify, toxicity, verifyPath, voteTransition, webhookSignature } from '../src/common/logic';

describe('text helpers', () => {
  it('slugifies', () => {
    assert.equal(slugify('  Hello, Wörld! Next.js 14 '), 'hello-world-next-js-14');
    assert.equal(slugify('!!!'), 'item');
  });
  it('extracts @mentions but not e-mails or code', () => {
    assert.deepEqual(extractMentions('hey @Alice and @bob_2, mail me a@b.com; `@notme` ```\n@nope\n```'), ['alice', 'bob_2']);
  });
  it('makes plain excerpts from markdown', () => {
    assert.equal(excerpt('# Title\n\nSome **bold** [link](http://x) ![img](y)', 40), 'Title Some bold link');
  });
  it('builds stable DM keys', () => assert.equal(dmKey('u2', 'u1'), dmKey('u1', 'u2')));
});

describe('ranking & votes', () => {
  it('hot score prefers newer posts at equal score and higher score at equal age', () => {
    const t = new Date('2026-12-01T00:00:00Z');
    assert.ok(hotScore(10, new Date(t.getTime() + 3600e3)) > hotScore(10, t));
    assert.ok(hotScore(100, t) > hotScore(10, t));
    assert.ok(hotScore(-5, t) < hotScore(0, t));
  });
  it('vote transitions: add, toggle off, flip', () => {
    assert.deepEqual(voteTransition(null, 'UP'), { next: 'UP', delta: 1 });
    assert.deepEqual(voteTransition('UP', 'UP'), { next: null, delta: -1 });
    assert.deepEqual(voteTransition('UP', 'DOWN'), { next: 'DOWN', delta: -2 });
    assert.deepEqual(voteTransition('DOWN', 'UP'), { next: 'UP', delta: 2 });
  });
});

describe('toxicity stub', () => {
  it('allows normal discussion', () => {
    assert.equal(toxicity('How do I deploy Next.js with Docker? Thanks!').action, 'allow');
    assert.equal(toxicity('This classic movie scene is killer').action, 'allow'); // no false hit on "kill"
  });
  it('flags insults and holds severe content / spam', () => {
    assert.equal(toxicity('you are a stupid idiot, shut up').action, 'flag');
    assert.equal(toxicity('just kys').action, 'hold');
    const spam = toxicity('FREE MONEY!!! click here https://a.io https://b.io https://c.io crypto giveaway');
    assert.equal(spam.action, 'hold');
    assert.ok(spam.labels.includes('spam') && spam.labels.includes('link-spam'));
  });
});

describe('signing', () => {
  const now = Date.UTC(2026, 11, 4);
  it('signs and verifies file URLs with expiry', () => {
    const { exp, sig } = signPath('u1/a.png', 'secret', 60, now);
    assert.ok(verifyPath('u1/a.png', exp, sig, 'secret', now));
    assert.ok(!verifyPath('u1/b.png', exp, sig, 'secret', now)); // other file
    assert.ok(!verifyPath('u1/a.png', exp, sig, 'secret', now + 61_000)); // expired
    assert.ok(!verifyPath('u1/a.png', exp, 'forged', 'secret', now));
  });
  it('signs webhook bodies', () => {
    assert.match(webhookSignature('{"a":1}', 's'), /^sha256=[0-9a-f]{64}$/);
  });
});

describe('comment trees', () => {
  it('nests replies and sorts siblings best-first', () => {
    const d = (m: number) => new Date(Date.UTC(2026, 0, 1, 0, m));
    const tree = buildTree([
      { id: 'a', parentId: null, score: 1, createdAt: d(1) },
      { id: 'b', parentId: null, score: 5, createdAt: d(2) },
      { id: 'c', parentId: 'a', score: 0, createdAt: d(3) },
      { id: 'd', parentId: 'a', score: 2, createdAt: d(4) },
      { id: 'e', parentId: 'missing', score: 0, createdAt: d(5) },
    ]);
    assert.deepEqual(tree.map((n) => n.id), ['b', 'a', 'e']);
    assert.deepEqual(tree[1].replies.map((n) => n.id), ['d', 'c']);
  });
});
