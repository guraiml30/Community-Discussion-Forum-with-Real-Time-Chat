/**
 * Pure domain logic (no DB / framework) → unit-tested in isolation:
 * slugs, @mentions, hot ranking, vote deltas, toxicity scoring, signed file URLs, webhook signatures, comment trees.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const slugify = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'item';

/** @handles in text (ignores e-mail addresses and code spans). */
export function extractMentions(text: string): string[] {
  const noCode = (text || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ');
  const out = new Set<string>();
  for (const m of noCode.matchAll(/(^|[^\w@.])@([a-z0-9_]{2,30})\b/gi)) out.add(m[2].toLowerCase());
  return [...out];
}

/**
 * Reddit-style "hot": log-scaled score + recency, so new posts can compete with old popular ones.
 * Every 12.5 hours of age ≈ one order of magnitude of votes.
 */
export function hotScore(score: number, createdAt: Date, epoch = Date.UTC(2024, 0, 1)) {
  const order = Math.log10(Math.max(Math.abs(score), 1));
  const sign = score > 0 ? 1 : score < 0 ? -1 : 0;
  const seconds = (createdAt.getTime() - epoch) / 1000;
  return Math.round((sign * order + seconds / 45000) * 1e7) / 1e7;
}

export type VoteKind = 'UP' | 'DOWN';
/**
 * Clicking the same arrow again removes the vote; clicking the other one flips it.
 * Returns the stored vote after the click and the change to apply to the score.
 */
export function voteTransition(prev: VoteKind | null, clicked: VoteKind): { next: VoteKind | null; delta: number } {
  const val = (v: VoteKind | null) => (v === 'UP' ? 1 : v === 'DOWN' ? -1 : 0);
  const next = prev === clicked ? null : clicked;
  return { next, delta: val(next) - val(prev) };
}

// ── toxicity stub (swap for Perspective API / a classifier) ─────────────────
const SEVERE = ['kill yourself', 'kys', 'go die', 'retard', 'faggot', 'nigger'];
const INSULTS = ['idiot', 'stupid', 'moron', 'dumb', 'loser', 'trash', 'pathetic', 'shut up', 'hate you', 'useless', 'bastard', 'f*ck', 'fuck', 'shit', 'bitch'];
const SPAM = ['buy now', 'free money', 'click here', 'crypto giveaway', 'earn $', 'whatsapp me', 'dm for price', 'limited offer'];

export interface ToxicityResult {
  score: number; // 0..1
  labels: string[];
  action: 'allow' | 'flag' | 'hold'; // hold = hidden until a moderator approves
}

export function toxicity(text: string): ToxicityResult {
  const t = ` ${(text || '').toLowerCase()} `;
  const labels: string[] = [];
  let score = 0;
  const hits = (list: string[]) => list.filter((w) => new RegExp(`(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\$]/g, '\\$&')}([^a-z]|$)`).test(t)).length;
  const severe = hits(SEVERE);
  const insults = hits(INSULTS);
  const spam = hits(SPAM);
  if (severe) { score += 0.8; labels.push('severe'); }
  if (insults) { score += Math.min(0.25 * insults, 0.6); labels.push('insult'); }
  if (spam) { score += Math.min(0.35 * spam, 0.7); labels.push('spam'); }
  const links = (t.match(/https?:\/\//g) ?? []).length;
  if (links >= 3) { score += 0.3; labels.push('link-spam'); }
  const letters = (text || '').replace(/[^A-Za-z]/g, '');
  if (letters.length >= 20 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.7) { score += 0.15; labels.push('shouting'); }
  if (/(.)\1{9,}/.test(t)) { score += 0.15; labels.push('repetition'); }
  score = Math.min(1, Math.round(score * 100) / 100);
  return { score, labels, action: score >= 0.8 ? 'hold' : score >= 0.5 ? 'flag' : 'allow' };
}

// ── signed URLs for uploads (S3-style presigned links, without S3) ──────────
export function signPath(key: string, secret: string, ttlSec = 3600, now = Date.now()) {
  const exp = Math.floor(now / 1000) + ttlSec;
  const sig = createHmac('sha256', secret).update(`${key}:${exp}`).digest('base64url');
  return { exp, sig };
}

export function verifyPath(key: string, exp: number, sig: string, secret: string, now = Date.now()) {
  if (!exp || exp < Math.floor(now / 1000)) return false;
  const expected = createHmac('sha256', secret).update(`${key}:${exp}`).digest('base64url');
  const a = Buffer.from(expected);
  const b = Buffer.from(sig || '');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** GitHub-style webhook signature header value. */
export const webhookSignature = (body: string, secret: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

// ── threaded comments ───────────────────────────────────────────────────────
export interface FlatComment { id: string; parentId: string | null; score: number; createdAt: Date }
export type TreeNode<T> = T & { replies: TreeNode<T>[] };

/** Builds a reply tree; siblings sorted best-first (score, then oldest). Orphans become top-level. */
export function buildTree<T extends FlatComment>(rows: T[]): TreeNode<T>[] {
  const byId = new Map<string, TreeNode<T>>(rows.map((r) => [r.id, { ...r, replies: [] }]));
  const roots: TreeNode<T>[] = [];
  for (const n of byId.values()) {
    const parent = n.parentId ? byId.get(n.parentId) : undefined;
    (parent ? parent.replies : roots).push(n);
  }
  const sort = (xs: TreeNode<T>[]) => {
    xs.sort((a, b) => b.score - a.score || a.createdAt.getTime() - b.createdAt.getTime());
    xs.forEach((x) => sort(x.replies));
  };
  sort(roots);
  return roots;
}

/** "a:b" with ids sorted so both users find the same DM room. */
export const dmKey = (a: string, b: string) => [a, b].sort().join(':');

/** Short plain-text excerpt from markdown (for previews, notifications, search). */
export function excerpt(md: string, max = 160) {
  const plain = (md || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}
