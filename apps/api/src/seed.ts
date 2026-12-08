/**
 * Idempotent demo community. Password for everyone: demo1234
 *   admin@agora.dev (Priya, ADMIN) · mod@agora.dev (Rahul, MOD) · alice@agora.dev · bob@agora.dev (members)
 * Categories, tagged posts with threaded comments + votes, chat channels with history, a DM, notifications,
 * and a moderation queue with an auto-held post and a user report.
 */
import { PrismaClient, VoteType } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { slugify, toxicity } from './common/logic';

const prisma = new PrismaClient();
const H = 3600_000;
const ago = (h: number) => new Date(Date.now() - h * H);

const USERS = [
  { email: 'admin@agora.dev', name: 'Priya Nair', handle: 'priya', role: 'ADMIN' as const, bio: 'Community admin. Ping me for anything.' },
  { email: 'mod@agora.dev', name: 'Rahul Verma', handle: 'rahul', role: 'MOD' as const, bio: 'Moderator · backend dev · chai enthusiast' },
  { email: 'alice@agora.dev', name: 'Alice Fernandes', handle: 'alice', role: 'MEMBER' as const, bio: 'Final-year CSE, building with Next.js' },
  { email: 'bob@agora.dev', name: 'Bob Singh', handle: 'bob', role: 'MEMBER' as const, bio: 'ML intern, Kaggle addict' },
  { email: 'chen@agora.dev', name: 'Chen Li', handle: 'chen', role: 'MEMBER' as const, bio: 'DevOps & Kubernetes' },
  { email: 'dana@agora.dev', name: 'Dana Kapoor', handle: 'dana', role: 'MEMBER' as const, bio: 'UI/UX designer who codes' },
  { email: 'eve@agora.dev', name: 'Eve Thomas', handle: 'eve', role: 'MEMBER' as const, bio: 'Hackathon junkie 🏆' },
  { email: 'farhan@agora.dev', name: 'Farhan Ali', handle: 'farhan', role: 'MEMBER' as const, bio: 'Learning Rust' },
];

const CATEGORIES = [
  { name: 'Announcements', desc: 'News from the team', color: '#ef4444' },
  { name: 'General', desc: 'Anything community-related', color: '#6366f1' },
  { name: 'Web Dev', desc: 'Frontend, backend, full-stack', color: '#0ea5e9' },
  { name: 'Data & AI', desc: 'ML, data science, LLMs', color: '#a855f7' },
  { name: 'Hackathons', desc: 'Find teams, share builds', color: '#f59e0b' },
  { name: 'Help Desk', desc: 'Stuck? Ask here', color: '#10b981' },
  { name: 'Off-topic', desc: 'Memes, music, chai', color: '#64748b' },
];

// [author, category, title, body, tags, hoursAgo, pinned]
const POSTS: [string, string, string, string, string[], number, boolean?][] = [
  ['priya', 'Announcements', 'Welcome to Agora 👋 Read this first', '## Welcome!\n\nAgora is our community forum **plus** real-time chat.\n\n- Ask questions in **Help Desk**\n- Find teammates in **Hackathons**\n- Hang out in `#general` on the Chat tab\n\nPlease be kind. Use the ⚑ flag button if something breaks the rules, and @rahul or I will take a look.', ['meta', 'rules'], 240, true],
  ['alice', 'Web Dev', 'Next.js App Router: server or client components for forms?', "I'm building a signup flow. Should the form be a **client component** with `useState`, or should I use **server actions**?\n\n```tsx\n'use server'\nexport async function signup(formData: FormData) { /* ... */ }\n```\n\nWhat are you all using in production? @rahul you mentioned server actions last week.", ['nextjs', 'react', 'forms'], 30],
  ['bob', 'Data & AI', 'Fine-tuning a small LLM on a laptop GPU: my results', 'I fine-tuned a 1B model with **LoRA** on an RTX 3060 (12 GB).\n\n| Setting | Value |\n|---|---|\n| rank | 16 |\n| epochs | 3 |\n| time | 2h 40m |\n\nEval accuracy went from 61% → 78% on my task. Happy to share the notebook!', ['llm', 'lora', 'pytorch'], 20],
  ['chen', 'Web Dev', 'Docker Compose healthchecks saved my sanity', 'Pro tip: use `depends_on: { condition: service_healthy }` so your API waits for Postgres instead of crashing on boot.\n\n```yaml\ndb:\n  healthcheck:\n    test: ["CMD-SHELL", "pg_isready -U postgres"]\n```', ['docker', 'devops', 'postgres'], 50],
  ['eve', 'Hackathons', 'Looking for a designer + ML person for Smart India Hackathon', "Our team (2 full-stack devs) is building an **AI crop-disease detector**. Need:\n\n1. A UI/UX designer, @dana are you free?\n2. Someone comfortable with CNNs\n\nDM me in chat!", ['sih', 'team-up', 'ml'], 8],
  ['farhan', 'Help Desk', 'Rust borrow checker: "cannot borrow as mutable more than once"', 'I have a `Vec<String>` and I\'m trying to push while iterating:\n\n```rust\nfor s in &v { v.push(s.clone()); }\n```\n\nWhy does Rust reject this and what\'s the idiomatic fix?', ['rust', 'beginner'], 5],
  ['dana', 'General', 'Show your desk setup 🖥️', 'Mine: 27" monitor, split keyboard, way too many plants 🪴. Post yours!', ['setup', 'fun'], 70],
  ['rahul', 'Web Dev', 'Socket.IO + Redis adapter: scaling chat across instances', 'If you run more than one websocket server, a message sent to instance A won\'t reach users on instance B, **unless** you use the Redis adapter.\n\nThis very forum does that: `apps/ws` publishes through Redis, so you can scale it horizontally.', ['websockets', 'redis', 'architecture'], 100],
  ['alice', 'Help Desk', 'Prisma: how to avoid N+1 queries when loading comments?', 'Loading a post with comments and each comment author makes 50+ queries. Is `include` the answer or should I use raw SQL?', ['prisma', 'performance'], 14],
  ['bob', 'Off-topic', 'Best chai spot near campus?', 'Settle this once and for all ☕', ['chai'], 3],
  ['chen', 'Data & AI', 'Vector databases compared: pgvector vs Qdrant vs Pinecone', '## TL;DR\n\n- **pgvector**: great if you already run Postgres\n- **Qdrant**: fast, easy to self-host\n- **Pinecone**: managed, pricier\n\nWhat are you using for RAG?', ['rag', 'vector-db', 'postgres'], 36],
  ['eve', 'Hackathons', 'We won 2nd place at HackMumbai! 🏆 Post-mortem inside', 'Built a real-time disaster-alert map in 36 hours.\n\n**What worked:** splitting into frontend/backend pairs, deploying early.\n**What didn\'t:** sleeping 2 hours 😵', ['win', 'post-mortem'], 60],
];

// [postIndex, author, body, parentIndex (within this post's comments) | null, hoursAgo]
const COMMENTS: [number, string, string, number | null, number][] = [
  [1, 'rahul', 'Server actions for simple forms. Fewer moving parts, works without JS, and you get progressive enhancement.', null, 28],
  [1, 'chen', 'Client component if you need instant validation as the user types.', null, 27],
  [1, 'alice', 'Thanks @rahul! Do you validate with Zod inside the action?', 0, 26],
  [1, 'rahul', 'Yep, `schema.safeParse(Object.fromEntries(formData))` and return field errors.', 2, 25],
  [2, 'chen', 'Nice results! Did you try QLoRA to fit a bigger model?', null, 18],
  [2, 'bob', 'Not yet, next weekend. 4-bit should let me try the 3B model.', 0, 17],
  [5, 'rahul', 'You are mutating `v` while holding an immutable borrow from the loop. Collect first: `let extra: Vec<_> = v.iter().cloned().collect(); v.extend(extra);`', null, 4],
  [5, 'farhan', 'That worked, thank you! The error makes sense now.', 0, 3],
  [4, 'dana', "I'm in! Let's talk in chat 🎨", null, 7],
  [8, 'rahul', '`include: { comments: { include: { author: true } } }` is a single round-trip per relation, not N+1. Prisma batches it.', null, 13],
  [9, 'dana', 'Chai Point near Gate 2, no contest.', null, 2],
  [9, 'eve', 'Hard disagree, the tapri behind the library 🔥', 0, 1],
  [6, 'chen', 'Ultrawide + vertical monitor for logs. Will post a photo later.', null, 60],
];

async function main() {
  if (await prisma.user.findUnique({ where: { email: 'admin@agora.dev' } })) {
    console.log('[seed] demo community already present');
    return;
  }
  const pw = await bcrypt.hash('demo1234', 10);
  const u: Record<string, string> = {};
  for (const x of USERS) u[x.handle] = (await prisma.user.create({ data: { ...x, password: pw, createdAt: ago(400) } })).id;

  const cat: Record<string, string> = {};
  for (const [i, c] of CATEGORIES.entries()) cat[c.name] = (await prisma.category.create({ data: { ...c, slug: slugify(c.name), order: i } })).id;

  const postIds: string[] = [];
  for (const [author, category, title, body, tags, h, pinned] of POSTS) {
    const p = await prisma.post.create({
      data: {
        authorId: u[author], categoryId: cat[category], title, contentMd: body, createdAt: ago(h), pinned: !!pinned,
        tags: { connectOrCreate: tags.map((t) => ({ where: { name: t }, create: { name: t, slug: slugify(t) } })) },
      },
    });
    postIds.push(p.id);
  }

  const perPost = new Map<number, string[]>();
  for (const [pi, author, body, parent, h] of COMMENTS) {
    const list = perPost.get(pi) ?? [];
    const c = await prisma.comment.create({ data: { postId: postIds[pi], authorId: u[author], contentMd: body, parentId: parent !== null ? list[parent] : null, createdAt: ago(h) } });
    list.push(c.id);
    perPost.set(pi, list);
    await prisma.post.update({ where: { id: postIds[pi] }, data: { commentCount: { increment: 1 } } });
  }

  // votes: deterministic pattern so scores differ; karma follows
  const handles = Object.keys(u);
  let seed = 3;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (const [i, pid] of postIds.entries()) {
    const author = u[POSTS[i][0]];
    let score = 0;
    for (const h of handles) {
      if (u[h] === author || rnd() < 0.35) continue;
      const type: VoteType = rnd() < 0.88 ? 'UP' : 'DOWN';
      await prisma.vote.create({ data: { userId: u[h], postId: pid, type } });
      score += type === 'UP' ? 1 : -1;
    }
    await prisma.post.update({ where: { id: pid }, data: { score } });
    await prisma.user.update({ where: { id: author }, data: { karma: { increment: score } } });
  }

  // a post held by the toxicity filter + a user report (moderation queue demo)
  const spamText = 'FREE MONEY!!! Crypto giveaway, click here https://scam.example https://scam2.example https://scam3.example';
  const tox = toxicity(spamText);
  const held = await prisma.post.create({ data: { authorId: u.farhan, categoryId: cat['General'], title: 'Earn ₹50,000/day from home', contentMd: spamText, status: 'PENDING', toxicity: tox.score, createdAt: ago(1) } });
  await prisma.flag.create({ data: { targetPostId: held.id, reason: `auto: ${tox.labels.join(', ')} (score ${tox.score})`, createdAt: ago(1) } });
  const rude = await prisma.comment.create({ data: { postId: postIds[9], authorId: u.farhan, contentMd: 'this is a stupid question, shut up', toxicity: toxicity('this is a stupid question, shut up').score, createdAt: ago(1) } });
  await prisma.post.update({ where: { id: postIds[9] }, data: { commentCount: { increment: 1 } } });
  await prisma.flag.create({ data: { targetCommentId: rude.id, reporterId: u.bob, reason: 'Rude / harassment', createdAt: ago(0.5) } });

  // chat
  const channels = [
    { name: 'general', topic: 'Say hi 👋' },
    { name: 'webdev', topic: 'Frontend, backend, everything in between' },
    { name: 'hackathons', topic: 'Team-ups and build logs' },
    { name: 'random', topic: 'Memes & off-topic' },
  ];
  const room: Record<string, string> = {};
  for (const c of channels) {
    const r = await prisma.room.create({ data: { kind: 'CHANNEL', name: c.name, slug: c.name, topic: c.topic, createdById: u.priya, createdAt: ago(300) } });
    room[c.name] = r.id;
    await prisma.roomMember.createMany({ data: Object.values(u).map((userId) => ({ roomId: r.id, userId, lastReadAt: ago(2) })) });
  }
  const MSGS: [string, string, string, number][] = [
    ['general', 'priya', 'Welcome everyone! Introduce yourselves 🎉', 48],
    ['general', 'alice', 'Hi! Alice here, working on a Next.js side project', 47],
    ['general', 'bob', 'Bob, ML stuff. Anyone up for a Kaggle comp?', 46],
    ['general', 'chen', "@bob count me in if it's tabular data", 45],
    ['general', 'eve', 'Hackathon this weekend, who is coming?', 6],
    ['general', 'dana', "Me! Bringing the Figma files 🎨", 5],
    ['webdev', 'alice', 'Is anyone using Tailwind v4 yet?', 30],
    ['webdev', 'rahul', 'Yes, the new engine is fast. Config moved to CSS.', 29],
    ['webdev', 'chen', 'Reminder: always add healthchecks to compose files 😅', 3],
    ['hackathons', 'eve', 'Team for SIH: need 1 designer + 1 ML. @dana @bob?', 8],
    ['hackathons', 'bob', 'I can do the CNN part!', 7],
    ['random', 'farhan', 'Rust compiler 1 – Farhan 0', 4],
    ['random', 'dana', 'Classic 😂', 4],
  ];
  for (const [r, a, text, h] of MSGS) await prisma.message.create({ data: { roomId: room[r], authorId: u[a], text, createdAt: ago(h) } });

  const dm = await prisma.room.create({ data: { kind: 'DM', dmKey: [u.alice, u.bob].sort().join(':'), members: { create: [{ userId: u.alice, lastReadAt: ago(3) }, { userId: u.bob, lastReadAt: ago(1) }] } } });
  for (const [a, text, h] of [['bob', 'Hey Alice, saw your Next.js question. Want to pair on it?', 3], ['alice', 'Yes please! Tomorrow evening?', 2.5], ['bob', 'Works for me 👍', 2]] as const) {
    await prisma.message.create({ data: { roomId: dm.id, authorId: u[a], text, createdAt: ago(h) } });
  }

  await prisma.notification.createMany({
    data: [
      { userId: u.alice, kind: 'reply', payload: { title: '@rahul replied to your comment', body: 'Yep, schema.safeParse(...) and return field errors.', url: `/post/${postIds[1]}`, actor: 'rahul' }, createdAt: ago(25) },
      { userId: u.alice, kind: 'dm', payload: { title: 'New message from @bob', body: 'Works for me 👍', url: `/chat?room=${dm.id}`, actor: 'bob' }, createdAt: ago(2) },
      { userId: u.rahul, kind: 'mention', payload: { title: '@alice mentioned you in “Next.js App Router…”', body: '@rahul you mentioned server actions last week.', url: `/post/${postIds[1]}`, actor: 'alice' }, createdAt: ago(30) },
      { userId: u.dana, kind: 'mention', payload: { title: '@eve mentioned you', body: 'A UI/UX designer, @dana are you free?', url: `/post/${postIds[4]}`, actor: 'eve' }, createdAt: ago(8) },
    ],
  });
  console.log(`[seed] ${USERS.length} users, ${POSTS.length + 1} posts, ${COMMENTS.length + 1} comments, ${channels.length} channels. Password: demo1234`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
