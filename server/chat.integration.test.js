/**
 * Qodo Chat — the database-backed guarantees.
 *
 * Runs the real module (router, services, PostgreSQL schema) behind a fake
 * identity adapter, over HTTP, against a real PostgreSQL from the shared test
 * harness. Without a database every suite skips loudly with the reason.
 */

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import cookieParser from 'cookie-parser';

import { startTestDatabase } from './projects/testDatabase.js';
import { createChatModule } from './chat/module.js';
import { createStandaloneAdapter } from './chat/adapters/standalone.js';
import { decideAlert } from './chat/notifications.js';
import { ASSISTANT_ID } from '../shared/chat/protocol.js';

const database = await startTestDatabase();
const SKIP = database.url ? false : database.reason;

const person = (id, name, extra = {}) => ({
  id,
  orgId: 'org-a',
  name,
  email: `${id}@test.local`,
  title: '',
  department: 'ops',
  avatarColor: '#334155',
  isAdmin: false,
  canCreateTasks: true,
  ...extra,
});

const people = {
  admin: person('u-admin', 'Amal Admin', { isAdmin: true }),
  sara: person('u-sara', 'Sara'),
  omar: person('u-omar', 'Omar'),
  nour: person('u-nour', 'Nour'),
  hana: person('u-hana', 'Hana'),
  mallory: person('u-mallory', 'Mallory', { orgId: 'org-b', isAdmin: true }),
};
const byId = new Map(Object.values(people).map((entry) => [entry.id, entry]));

const pushes = [];
const inbox = [];
const createdTasks = [];

const adapter = {
  mode: 'test',
  chatPath: '/chat',
  async authenticate(req) {
    return byId.get(req.get('x-test-user')) ?? null;
  },
  async directory(orgId) {
    return Object.values(people).filter((entry) => entry.orgId === orgId);
  },
  async push(target, payload) {
    pushes.push({ to: target.id, ...payload });
  },
  async inbox(target, payload) {
    inbox.push({ to: target.id, ...payload });
  },
  async createTask(actor, input) {
    createdTasks.push({ actor: actor.id, ...input });
    return { externalId: `ext-${createdTasks.length}`, externalRef: `T-${createdTasks.length}`, externalUrl: '/tasks?task=x', notifiesAssignee: true };
  },
};

let chat;
let server;
let base;

const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(user, method, path, body, { raw, headers = {} } = {}) {
  const response = await fetch(`${base}/api/chat${path}`, {
    method,
    headers: {
      ...(user ? { 'x-test-user': user.id } : {}),
      ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const type = response.headers.get('content-type') || '';
  const payload = type.includes('application/json') ? await response.json() : Buffer.from(await response.arrayBuffer());
  return { status: response.status, body: payload, headers: response.headers };
}

/** Opens an SSE stream and collects events until closed. */
function stream(user) {
  const controller = new AbortController();
  const events = [];
  const ready = (async () => {
    const response = await fetch(`${base}/api/chat/stream`, {
      headers: { 'x-test-user': user.id },
      signal: controller.signal,
    });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let resolved = false;
    return new Promise((resolve) => {
      (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index;
            while ((index = buffer.indexOf('\n\n')) !== -1) {
              const frame = buffer.slice(0, index);
              buffer = buffer.slice(index + 2);
              const name = /^event: (.+)$/m.exec(frame)?.[1];
              const data = /^data: (.+)$/m.exec(frame)?.[1];
              if (name) events.push({ name, data: data ? JSON.parse(data) : null });
              if (name === 'ready' && !resolved) {
                resolved = true;
                resolve();
              }
            }
          }
        } catch {
          /* aborted */
        }
      })();
    });
  })();
  return { events, ready, close: () => controller.abort() };
}

before(async () => {
  if (SKIP) return;
  chat = createChatModule({ adapter, databaseUrl: database.url, aiProvider: null, log: { log() {}, warn() {}, error: console.error } });
  await chat.start();
  const app = express();
  app.use(cookieParser());
  app.use('/api/chat', chat.router);
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (chat) await chat.stop();
  await database.stop?.();
});

describe('Qodo Chat — conversations and messages', { skip: SKIP }, () => {
  let direct;

  test('bootstrap lists people of the same organisation only, and an assistant thread', async () => {
    const { status, body } = await call(people.sara, 'GET', '/bootstrap');
    assert.equal(status, 200);
    assert.ok(body.people.every((entry) => entry.id !== people.mallory.id));
    assert.ok(body.conversations.some((entry) => entry.kind === 'assistant'));
    assert.equal(body.capabilities.ai.enabled, false);
  });

  test('a signed-out request is refused', async () => {
    const { status } = await call(null, 'GET', '/bootstrap');
    assert.equal(status, 401);
  });

  test('opening a direct chat twice — even at once — yields one conversation', async () => {
    const [a, b] = await Promise.all([
      call(people.sara, 'POST', '/conversations/direct', { userId: people.omar.id }),
      call(people.omar, 'POST', '/conversations/direct', { userId: people.sara.id }),
    ]);
    assert.equal(a.status, 200);
    assert.equal(a.body.conversation.id, b.body.conversation.id);
    direct = a.body.conversation;
    assert.equal(direct.peerId, people.omar.id);
  });

  test('cannot open a direct chat with someone from another organisation', async () => {
    const { status, body } = await call(people.sara, 'POST', '/conversations/direct', { userId: people.mallory.id });
    assert.equal(status, 400);
    assert.equal(body.error, 'unknown_person');
  });

  test('messages are numbered, counted unread for the reader, and read state moves', async () => {
    const first = await call(people.sara, 'POST', `/conversations/${direct.id}/messages`, { body: 'Hello Omar' });
    const second = await call(people.sara, 'POST', `/conversations/${direct.id}/messages`, { body: 'Are you there?' });
    assert.equal(first.status, 201);
    assert.equal(second.body.message.seq, first.body.message.seq + 1);

    const omarList = await call(people.omar, 'GET', '/conversations');
    assert.equal(omarList.body.conversations.find((entry) => entry.id === direct.id).unread, 2);
    const saraList = await call(people.sara, 'GET', '/conversations');
    assert.equal(saraList.body.conversations.find((entry) => entry.id === direct.id).unread, 0);

    const read = await call(people.omar, 'POST', `/conversations/${direct.id}/read`, { seq: second.body.message.seq });
    assert.equal(read.body.lastReadSeq, second.body.message.seq);
    const after = await call(people.omar, 'GET', '/unread');
    assert.equal(after.body.total, 0);
  });

  test('a read position cannot run past the end of the conversation', async () => {
    const { body } = await call(people.omar, 'POST', `/conversations/${direct.id}/read`, { seq: 999_999 });
    const detail = await call(people.omar, 'GET', `/conversations/${direct.id}`);
    assert.equal(body.lastReadSeq, detail.body.conversation.lastSeq);
  });

  test('a retried send with the same client id stores the message once', async () => {
    const clientId = 'retry-1';
    const a = await call(people.sara, 'POST', `/conversations/${direct.id}/messages`, { body: 'once', clientId });
    const b = await call(people.sara, 'POST', `/conversations/${direct.id}/messages`, { body: 'once', clientId });
    assert.equal(a.body.message.id, b.body.message.id);
  });

  test('outsiders and other tenants get 404, never the conversation', async () => {
    assert.equal((await call(people.nour, 'GET', `/conversations/${direct.id}/messages`)).status, 404);
    assert.equal((await call(people.mallory, 'GET', `/conversations/${direct.id}`)).status, 404);
    assert.equal((await call(people.mallory, 'POST', `/conversations/${direct.id}/messages`, { body: 'x' })).status, 404);
  });

  test('empty, oversized and malformed messages are refused', async () => {
    assert.equal((await call(people.sara, 'POST', `/conversations/${direct.id}/messages`, { body: '   ' })).body.error, 'empty_message');
    assert.equal(
      (await call(people.sara, 'POST', `/conversations/${direct.id}/messages`, { body: 'x'.repeat(8001) })).body.error,
      'message_too_long'
    );
    assert.equal((await call(people.sara, 'GET', '/conversations/not-a-uuid')).status, 404);
  });

  test('edits are the author’s own and mark the message edited; deletes blank it for everyone', async () => {
    const sent = await call(people.sara, 'POST', `/conversations/${direct.id}/messages`, { body: 'typo' });
    const id = sent.body.message.id;
    assert.equal((await call(people.omar, 'PATCH', `/conversations/${direct.id}/messages/${id}`, { body: 'hijack' })).status, 403);
    const edited = await call(people.sara, 'PATCH', `/conversations/${direct.id}/messages/${id}`, { body: 'fixed' });
    assert.equal(edited.body.message.body, 'fixed');
    assert.ok(edited.body.message.editedAt);
    // The other side of a direct chat cannot delete what Sara said.
    assert.equal((await call(people.omar, 'DELETE', `/conversations/${direct.id}/messages/${id}`)).status, 403);
    const removed = await call(people.sara, 'DELETE', `/conversations/${direct.id}/messages/${id}`);
    assert.equal(removed.body.message.body, '');
    assert.ok(removed.body.message.deletedAt);
    const page = await call(people.omar, 'GET', `/conversations/${direct.id}/messages`);
    assert.equal(page.body.messages.find((entry) => entry.id === id).body, '');
  });

  test('reactions toggle, and only real emoji are accepted', async () => {
    const sent = await call(people.sara, 'POST', `/conversations/${direct.id}/messages`, { body: 'react to me' });
    const id = sent.body.message.id;
    const on = await call(people.omar, 'POST', `/conversations/${direct.id}/messages/${id}/reactions`, { emoji: '👍' });
    assert.deepEqual(on.body.message.reactions, [{ emoji: '👍', userIds: [people.omar.id] }]);
    const off = await call(people.omar, 'POST', `/conversations/${direct.id}/messages/${id}/reactions`, { emoji: '👍' });
    assert.deepEqual(off.body.message.reactions, []);
    assert.equal((await call(people.omar, 'POST', `/conversations/${direct.id}/messages/${id}/reactions`, { emoji: 'hello' })).status, 400);
  });

  test('search finds only messages in conversations the searcher is in', async () => {
    await call(people.sara, 'POST', `/conversations/${direct.id}/messages`, { body: 'quarterly budget draft' });
    const found = await call(people.omar, 'GET', `/search?q=${encodeURIComponent('budget')}`);
    assert.ok(found.body.results.some((entry) => entry.body.includes('quarterly budget')));
    const outsider = await call(people.nour, 'GET', `/search?q=${encodeURIComponent('budget')}`);
    assert.equal(outsider.body.results.length, 0);
    // LIKE wildcards are matched literally, not as patterns.
    const wildcard = await call(people.omar, 'GET', `/search?q=${encodeURIComponent('%%')}`);
    assert.equal(wildcard.body.results.length, 0);
  });
});

describe('Qodo Chat — groups, channels and roles', { skip: SKIP }, () => {
  let group;
  let announcements;

  test('a group needs a title and members; the creator owns it', async () => {
    assert.equal((await call(people.sara, 'POST', '/conversations', { kind: 'group', title: '', memberIds: [people.omar.id] })).body.error, 'title_required');
    assert.equal((await call(people.sara, 'POST', '/conversations', { kind: 'group', title: 'Ops' })).body.error, 'members_required');
    const created = await call(people.sara, 'POST', '/conversations', { kind: 'group', title: 'Ops', memberIds: [people.omar.id] });
    assert.equal(created.status, 201);
    group = created.body.conversation;
    assert.equal(group.me.role, 'owner');
    assert.equal(group.memberCount, 2);
  });

  test('mentions record only people in the room; @all needs the right', async () => {
    const body = `Ping <@${people.omar.id}> and <@${people.nour.id}> <@all>`;
    const sent = await call(people.sara, 'POST', `/conversations/${group.id}/messages`, { body });
    assert.deepEqual(sent.body.message.mentions, [people.omar.id]);
    assert.equal(sent.body.message.mentionAll, true);
    const list = await call(people.omar, 'GET', '/conversations');
    assert.ok(list.body.conversations.find((entry) => entry.id === group.id).unreadMentions >= 1);
  });

  test('a newcomer to a group starts reading from the moment they join', async () => {
    await call(people.sara, 'POST', `/conversations/${group.id}/messages`, { body: 'before Nour joined' });
    const added = await call(people.sara, 'POST', `/conversations/${group.id}/members`, { userIds: [people.nour.id] });
    assert.equal(added.status, 200);
    const page = await call(people.nour, 'GET', `/conversations/${group.id}/messages`);
    assert.ok(page.body.messages.every((entry) => entry.body !== 'before Nour joined'));
    assert.ok(page.body.messages.some((entry) => entry.kind === 'system' && entry.meta.event === 'added'));
  });

  test('members cannot manage the room; moderators can; nobody removes the owner', async () => {
    assert.equal((await call(people.omar, 'PATCH', `/conversations/${group.id}`, { title: 'Mine' })).status, 403);
    assert.equal((await call(people.omar, 'POST', `/conversations/${group.id}/members`, { userIds: [people.hana.id] })).status, 403);
    await call(people.sara, 'PATCH', `/conversations/${group.id}/members/${people.omar.id}`, { role: 'admin' });
    assert.equal((await call(people.omar, 'PATCH', `/conversations/${group.id}`, { title: 'Operations' })).status, 200);
    assert.equal((await call(people.omar, 'DELETE', `/conversations/${group.id}/members/${people.sara.id}`)).status, 403);
  });

  test('a moderator may delete someone else’s message in a group', async () => {
    const sent = await call(people.nour, 'POST', `/conversations/${group.id}/messages`, { body: 'off topic' });
    const removed = await call(people.omar, 'DELETE', `/conversations/${group.id}/messages/${sent.body.message.id}`);
    assert.equal(removed.status, 200);
    const log = await call(people.admin, 'GET', '/admin/audit');
    assert.ok(log.body.entries.some((entry) => entry.action === 'message.delete_other'));
  });

  test('removed members lose the conversation and its files', async () => {
    const removed = await call(people.sara, 'DELETE', `/conversations/${group.id}/members/${people.nour.id}`);
    assert.equal(removed.status, 200);
    assert.equal((await call(people.nour, 'GET', `/conversations/${group.id}/messages`)).status, 404);
    const list = await call(people.nour, 'GET', '/conversations');
    assert.ok(!list.body.conversations.some((entry) => entry.id === group.id));
  });

  test('when the owner leaves, ownership passes to an admin', async () => {
    await call(people.sara, 'POST', `/conversations/${group.id}/leave`);
    const detail = await call(people.omar, 'GET', `/conversations/${group.id}`);
    assert.equal(detail.body.members.find((entry) => entry.userId === people.omar.id).role, 'owner');
  });

  test('announcement channels are read-only for members, and public channels are joinable with history', async () => {
    const created = await call(people.admin, 'POST', '/conversations', {
      kind: 'channel',
      title: 'Company news',
      visibility: 'public',
      posting: 'admins',
    });
    announcements = created.body.conversation;
    await call(people.admin, 'POST', `/conversations/${announcements.id}/messages`, { body: 'Welcome all' });
    const browse = await call(people.hana, 'GET', '/channels');
    assert.ok(browse.body.channels.some((entry) => entry.id === announcements.id && !entry.joined));
    const joined = await call(people.hana, 'POST', `/channels/${announcements.id}/join`);
    assert.equal(joined.status, 200);
    const page = await call(people.hana, 'GET', `/conversations/${announcements.id}/messages`);
    assert.ok(page.body.messages.some((entry) => entry.body === 'Welcome all'));
    const post = await call(people.hana, 'POST', `/conversations/${announcements.id}/messages`, { body: 'me too' });
    assert.equal(post.status, 403);
    assert.equal(post.body.error, 'read_only');
  });

  test('private channels cannot be joined by id', async () => {
    const created = await call(people.admin, 'POST', '/conversations', { kind: 'channel', title: 'Board', visibility: 'private' });
    assert.equal((await call(people.hana, 'POST', `/channels/${created.body.conversation.id}/join`)).status, 404);
    assert.equal((await call(people.mallory, 'POST', `/channels/${announcements.id}/join`)).status, 404);
  });
});

describe('Qodo Chat — files', { skip: SKIP }, () => {
  let room;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

  before(async () => {
    if (SKIP) return;
    room = (await call(people.sara, 'POST', '/conversations', { kind: 'group', title: 'Files', memberIds: [people.omar.id] })).body.conversation;
  });

  const upload = (user, bytes, name, type) =>
    call(user, 'POST', `/conversations/${room.id}/files`, undefined, {
      raw: bytes,
      headers: { 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-type': type },
    });

  test('a draft is visible to its uploader only; once sent, to the room', async () => {
    const uploaded = await upload(people.sara, png, 'chart.png', 'image/png');
    assert.equal(uploaded.status, 201);
    const fileId = uploaded.body.file.id;
    assert.equal((await call(people.omar, 'GET', `/files/${fileId}`)).status, 404);
    assert.equal((await call(people.sara, 'GET', `/files/${fileId}`)).status, 200);
    const sent = await call(people.sara, 'POST', `/conversations/${room.id}/messages`, { body: '', fileIds: [fileId] });
    assert.equal(sent.body.message.files.length, 1);
    const fetched = await call(people.omar, 'GET', `/files/${fileId}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.headers.get('content-type'), 'image/png');
    // Deleting the message takes the file with it.
    await call(people.sara, 'DELETE', `/conversations/${room.id}/messages/${sent.body.message.id}`);
    assert.equal((await call(people.omar, 'GET', `/files/${fileId}`)).status, 404);
  });

  test('somebody else’s draft cannot be attached', async () => {
    const uploaded = await upload(people.sara, png, 'a.png', 'image/png');
    const stolen = await call(people.omar, 'POST', `/conversations/${room.id}/messages`, { body: 'mine', fileIds: [uploaded.body.file.id] });
    assert.equal(stolen.body.error, 'unknown_file');
  });

  test('a file pretending to be an image, and any HTML or SVG, is served as a download', async () => {
    const fake = await upload(people.sara, Buffer.from('<script>alert(1)</script>'), 'x.png', 'image/png');
    assert.equal(fake.body.file.mime, 'application/octet-stream');
    const svg = await upload(people.sara, Buffer.from('<svg onload="alert(1)"/>'), 'x.svg', 'image/svg+xml');
    await call(people.sara, 'POST', `/conversations/${room.id}/messages`, { body: 'svg', fileIds: [svg.body.file.id] });
    const fetched = await call(people.omar, 'GET', `/files/${svg.body.file.id}`);
    assert.equal(fetched.headers.get('content-type'), 'application/octet-stream');
    assert.match(fetched.headers.get('content-disposition'), /^attachment/);
    assert.match(fetched.headers.get('content-security-policy'), /sandbox/);
  });
});

describe('Qodo Chat — tasks and the assistant', { skip: SKIP }, () => {
  test('a task raised for someone lands as a card in a direct chat with them', async () => {
    const created = await call(people.sara, 'POST', '/tasks', {
      title: 'Prepare the offer',
      dueDate: '2026-12-10',
      priority: 'high',
      assigneeIds: [people.omar.id],
      note: 'Needed for tomorrow',
    });
    assert.equal(created.status, 201);
    const [result] = created.body.results;
    assert.equal(result.ok, true);
    assert.equal(result.task.externalRef, 'T-1');
    const page = await call(people.omar, 'GET', `/conversations/${result.conversationId}/messages`);
    const card = page.body.messages.find((entry) => entry.kind === 'task');
    assert.equal(card.task.title, 'Prepare the offer');
    assert.equal(card.body, 'Needed for tomorrow');
    assert.equal(card.meta.silentPush, true);
  });

  test('only administrators may speak as the assistant', async () => {
    const refused = await call(people.sara, 'POST', '/tasks', { title: 'x', assigneeIds: [people.omar.id], asAssistant: true });
    assert.equal(refused.status, 403);
    const dispatched = await call(people.admin, 'POST', '/tasks', {
      title: 'Visit the client',
      assigneeIds: [people.omar.id, people.hana.id],
      asAssistant: true,
      dueDate: '2026-12-08',
    });
    assert.equal(dispatched.body.results.filter((entry) => entry.ok).length, 2);
    const omar = await call(people.omar, 'GET', '/bootstrap');
    const thread = omar.body.conversations.find((entry) => entry.kind === 'assistant');
    const page = await call(people.omar, 'GET', `/conversations/${thread.id}/messages`);
    const card = page.body.messages.find((entry) => entry.kind === 'task' && entry.task?.title === 'Visit the client');
    assert.equal(card.senderId, ASSISTANT_ID);
    assert.equal(card.meta.onBehalfOf, people.admin.id);
    const log = await call(people.admin, 'GET', '/admin/audit?action=task.dispatch_as_assistant');
    assert.equal(log.body.entries.length, 2);
  });

  test('a message can be dispatched to several people as the assistant', async () => {
    const result = await call(people.admin, 'POST', '/dispatch/message', {
      recipientIds: [people.sara.id, people.hana.id],
      body: 'Meeting moved to 3pm',
      asAssistant: true,
    });
    assert.equal(result.body.results.every((entry) => entry.ok), true);
  });

  test('without a model, the assistant explains itself once, and AI endpoints say so', async () => {
    const boot = await call(people.hana, 'GET', '/bootstrap');
    const thread = boot.body.conversations.find((entry) => entry.kind === 'assistant');
    await call(people.hana, 'POST', `/conversations/${thread.id}/messages`, { body: 'summarise my day' });
    await call(people.hana, 'POST', `/conversations/${thread.id}/messages`, { body: 'hello?' });
    await settle(300);
    const page = await call(people.hana, 'GET', `/conversations/${thread.id}/messages`);
    const replies = page.body.messages.filter((entry) => entry.meta?.template === 'ai_off');
    assert.equal(replies.length, 1);
    const summary = await call(people.hana, 'POST', `/conversations/${thread.id}/ai/summary`, {});
    assert.equal(summary.status, 503);
    assert.equal(summary.body.error, 'ai_not_configured');
  });

  test('«new conversation» starts a conversation of its own, kept in a history that can be reopened', async () => {
    const assistantOf = async (person) => (await call(person, 'GET', '/bootstrap')).body.conversations.filter((entry) => entry.kind === 'assistant');
    const [first] = await assistantOf(people.sara);
    await call(people.sara, 'POST', `/conversations/${first.id}/messages`, { body: 'How did sales do this week?' });
    await settle(200);

    // A new, empty conversation of its own: nothing of the first comes along.
    const started = await call(people.sara, 'POST', '/assistant/new', {});
    assert.equal(started.status, 200);
    assert.equal(started.body.created, true);
    const second = started.body.conversationId;
    assert.notEqual(second, first.id);
    const fresh = await call(people.sara, 'GET', `/conversations/${second}/messages`);
    assert.equal(fresh.body.messages.length, 0);

    // The chat list keeps one Qodo Assistant entry: the current one.
    assert.deepEqual((await assistantOf(people.sara)).map((entry) => entry.id), [second]);

    // Pressing it again before asking anything does not pile up empty conversations.
    const again = await call(people.sara, 'POST', '/assistant/new', {});
    assert.equal(again.body.conversationId, second);
    assert.equal(again.body.created, false);

    // The history lists both, the first titled by its first question.
    let history = (await call(people.sara, 'GET', '/assistant/conversations')).body.conversations;
    assert.equal(history.find((entry) => entry.id === first.id)?.title, 'How did sales do this week?');
    assert.equal(history.find((entry) => entry.id === second)?.current, true);

    // Reopening the first makes it current again, with its messages, and files the second away.
    await call(people.sara, 'POST', `/conversations/${second}/messages`, { body: 'Who is late today?' });
    const reopened = await call(people.sara, 'POST', `/assistant/conversations/${first.id}/open`, {});
    assert.equal(reopened.status, 200);
    assert.equal(reopened.body.conversationId, first.id);
    assert.deepEqual((await assistantOf(people.sara)).map((entry) => entry.id), [first.id]);
    const old = await call(people.sara, 'GET', `/conversations/${first.id}/messages`);
    assert.ok(old.body.messages.some((entry) => entry.body === 'How did sales do this week?'));
    history = (await call(people.sara, 'GET', '/assistant/conversations')).body.conversations;
    assert.equal(history.find((entry) => entry.id === first.id)?.current, true);
    assert.equal(history.find((entry) => entry.id === second)?.title, 'Who is late today?');

    // Nobody else can list or reopen it.
    assert.ok(!(await call(people.omar, 'GET', '/assistant/conversations')).body.conversations.some((entry) => entry.id === first.id));
    assert.equal((await call(people.omar, 'POST', `/assistant/conversations/${second}/open`, {})).status, 404);
    assert.equal((await call(people.sara, 'POST', '/assistant/conversations/not-an-id/open', {})).status, 404);
  });

  test('a voice message is transcribed and sent as the person\'s message to Qodo Assistant', async () => {
    const voice = (person, audio, headers = {}) =>
      call(person, 'POST', '/assistant/voice', undefined, { raw: audio, headers: { 'Content-Type': 'audio/webm', 'X-Voice-Seconds': '7', ...headers } });

    // Off until the host gives the chat a transcriber.
    chat.setTranscriber(null);
    assert.equal((await call(people.omar, 'GET', '/bootstrap')).body.capabilities.voice, false);
    assert.equal((await voice(people.omar, Buffer.from('audio'))).status, 503);

    const heard = [];
    chat.setTranscriber(async (user, audio, mimeType, purpose) => {
      heard.push({ user: user.id, bytes: audio.length, mimeType, purpose });
      return { text: 'مين عنده تاسكات متأخرة؟' };
    });
    // Talking to the assistant by voice is for management only: with no host
    // rule nobody may, and the host's rule decides per person.
    assert.equal((await call(people.omar, 'GET', '/bootstrap')).body.capabilities.voice, false);
    const refused = await voice(people.omar, Buffer.from('fake-opus-audio'));
    assert.deepEqual([refused.status, refused.body.error], [403, 'voice_admin_only']);
    chat.setVoiceAccess(async (user) => user.id === people.omar.id);
    assert.equal((await call(people.sara, 'GET', '/bootstrap')).body.capabilities.voice, false, 'not management: no mic for the assistant');
    assert.equal((await voice(people.sara, Buffer.from('fake-opus-audio'))).status, 403);
    assert.equal(heard.length, 0, 'nothing sent to be transcribed for someone refused');
    assert.equal((await call(people.omar, 'GET', '/bootstrap')).body.capabilities.voice, true);
    const sent = await voice(people.omar, Buffer.from('fake-opus-audio'));
    assert.equal(sent.status, 200);
    assert.deepEqual(heard, [{ user: people.omar.id, bytes: 15, mimeType: 'audio/webm', purpose: 'assistant' }]);
    assert.equal(sent.body.message.body, 'مين عنده تاسكات متأخرة؟');
    assert.equal(sent.body.message.senderId, people.omar.id);
    assert.deepEqual(sent.body.message.meta.voice, { seconds: 7 });
    const current = (await call(people.omar, 'GET', '/bootstrap')).body.conversations.find((entry) => entry.kind === 'assistant');
    assert.equal(sent.body.conversationId, current.id, 'into their current assistant conversation');

    // A failed transcription posts nothing and says why.
    chat.setTranscriber(async () => { throw Object.assign(new Error('silence'), { code: 'nothing_heard' }); });
    const silent = await voice(people.omar, Buffer.from('x'));
    assert.equal(silent.status, 400);
    assert.equal(silent.body.error, 'nothing_heard');
    chat.setTranscriber(null);
    chat.setVoiceAccess(null);
  });

  test('a voice note in a group is the recording itself; its words follow when the host can transcribe', async () => {
    const room = (await call(people.sara, 'POST', '/conversations', { kind: 'group', title: 'Voice', memberIds: [people.omar.id] })).body.conversation;
    const note = (person, audio, headers = {}) =>
      call(person, 'POST', `/conversations/${room.id}/voice`, undefined, { raw: audio, headers: { 'Content-Type': 'audio/webm;codecs=opus', 'X-Voice-Seconds': '12', ...headers } });
    const audio = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(400, 7)]);

    chat.setTranscriber(null);
    const sent = await note(people.sara, audio);
    assert.equal(sent.status, 201);
    const message = sent.body.message;
    assert.equal(message.body, '');
    assert.deepEqual(message.meta.voice, { seconds: 12 });
    assert.equal(message.files.length, 1);
    assert.equal(message.files[0].mime, 'audio/webm');
    // Omar plays the same bytes back.
    const played = await call(people.omar, 'GET', `/files/${message.files[0].id}`);
    assert.equal(played.status, 200);
    assert.equal(Buffer.compare(played.body, audio), 0);
    // Not a member, not a format, not a recording: refused.
    assert.equal((await note(people.nour, audio)).status, 404);
    assert.equal((await note(people.sara, audio, { 'Content-Type': 'text/html' })).body.error, 'unsupported_audio');
    assert.equal((await note(people.sara, Buffer.from('x'))).body.error, 'empty_recording');

    // With a transcriber, the words arrive on the same message a moment later.
    chat.setTranscriber(async () => ({ text: 'يا عمر محتاجين التقرير النهارده' }));
    const heard = await note(people.sara, audio, { 'X-Voice-Seconds': '4' });
    await settle(300);
    const page = await call(people.omar, 'GET', `/conversations/${room.id}/messages`);
    const stored = page.body.messages.find((entry) => entry.id === heard.body.message.id);
    assert.deepEqual(stored.meta.voice, { seconds: 4, transcript: 'يا عمر محتاجين التقرير النهارده' });
    chat.setTranscriber(null);
  });

  test('«seen by»: the sender, and in a group its moderators and the admins, for any message', async () => {
    const room = (await call(people.sara, 'POST', '/conversations', { kind: 'group', title: 'Seen', memberIds: [people.omar.id, people.nour.id, people.admin.id] })).body.conversation;
    const sent = (await call(people.omar, 'POST', `/conversations/${room.id}/messages`, { body: 'hello' })).body.message;
    await call(people.nour, 'POST', `/conversations/${room.id}/read`, { seq: sent.seq });
    const info = (who) => call(who, 'GET', `/conversations/${room.id}/messages/${sent.id}/info`);
    const own = await info(people.omar);
    assert.deepEqual(own.body.readBy, [people.nour.id]);
    const asOwner = await info(people.sara);
    assert.equal(asOwner.status, 200, 'the group owner sees it');
    assert.ok(!asOwner.body.readBy.includes(people.omar.id) && !asOwner.body.pending.includes(people.omar.id), 'the sender is not counted');
    assert.equal((await info(people.admin)).status, 200, 'a workspace admin sees it');
    // A plain member does not.
    assert.equal((await info(people.nour)).status, 403);
  });

  test('message info says when each person read it, and keeps the first time', async () => {
    const room = (await call(people.sara, 'POST', '/conversations', { kind: 'group', title: 'Times', memberIds: [people.omar.id, people.nour.id, people.hana.id] })).body.conversation;
    const first = (await call(people.sara, 'POST', `/conversations/${room.id}/messages`, { body: 'التقرير جاهز؟' })).body.message;
    const before = Date.now();
    await call(people.omar, 'POST', `/conversations/${room.id}/read`, { seq: first.seq });
    await call(people.hana, 'GET', '/bootstrap'); // reached Hana's phone, not opened
    const info = async () => (await call(people.sara, 'GET', `/conversations/${room.id}/messages/${first.id}/info`)).body;
    let out = await info();
    assert.deepEqual(out.readBy, [people.omar.id]);
    const readAt = Date.parse(out.times[people.omar.id].readAt);
    assert.ok(readAt >= before - 2000 && readAt <= Date.now() + 2000, 'Omar’s read time is now');
    assert.ok(out.times[people.hana.id]?.deliveredAt, 'Hana: when it reached her');
    assert.equal(out.times[people.hana.id]?.readAt, undefined);
    assert.ok(out.sentAt);
    assert.equal(out.times[people.sara.id], undefined, 'never the sender');

    // Marked unread and read again later: still the first time it was read.
    await call(people.omar, 'POST', `/conversations/${room.id}/unread`, { seq: first.seq });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const second = (await call(people.sara, 'POST', `/conversations/${room.id}/messages`, { body: 'تمام' })).body.message;
    await call(people.omar, 'POST', `/conversations/${room.id}/read`, { seq: second.seq });
    out = await info();
    assert.equal(Date.parse(out.times[people.omar.id].readAt), readAt, 'the first read, not the re-read');

    // Someone who hides read receipts shows no read time.
    await call(people.nour, 'PATCH', '/settings', { readReceipts: false });
    try {
      await call(people.nour, 'POST', `/conversations/${room.id}/read`, { seq: second.seq });
      out = await info();
      assert.equal(out.readBy.includes(people.nour.id), false);
      assert.equal(out.times[people.nour.id]?.readAt, undefined);
    } finally {
      await call(people.nour, 'PATCH', '/settings', { readReceipts: true });
    }
  });

  test('a chat-only task can be completed by its assignee from the card', async () => {
    const saved = adapter.createTask;
    adapter.createTask = async () => null;
    try {
      const created = await call(people.sara, 'POST', '/tasks', { title: 'Local task', assigneeIds: [people.omar.id] });
      const task = created.body.results[0].task;
      assert.equal((await call(people.nour, 'PATCH', `/tasks/${task.id}`, { status: 'done' })).status, 404);
      const done = await call(people.omar, 'PATCH', `/tasks/${task.id}`, { status: 'done' });
      assert.equal(done.body.task.status, 'done');
      const list = await call(people.omar, 'GET', '/tasks?scope=assigned');
      assert.ok(list.body.tasks.some((entry) => entry.id === task.id && entry.status === 'done'));
    } finally {
      adapter.createTask = saved;
    }
  });
});

describe('Qodo Chat — Mosaed in the background', { skip: SKIP }, () => {
  const assistantThread = async (person) => {
    const conversation = (await call(person, 'GET', '/bootstrap')).body.conversations.find((entry) => entry.kind === 'assistant');
    return (await call(person, 'GET', `/conversations/${conversation.id}/messages`)).body.messages;
  };
  const detected = [];
  const host = {
    async detectTask(sender, input) {
      detected.push({ sender: sender.id, text: input.text, members: input.members.map((member) => member.id), asked: Boolean(input.asked) });
      const omar = input.members.find((member) => member.name === 'Omar');
      return /التقرير/.test(input.text) ? { task: true, title: 'تقرير المبيعات', assigneeIds: [omar.id], dueDate: '2026-12-10', priority: 'normal', why: 'فيها ميعاد تسليم' } : null;
    },
    async awayOf(_asker, peer) {
      return peer.id === people.hana.id ? { until: '2026-12-12', half: false } : null;
    },
    async allowed(_sender, list) {
      return new Set(list.filter((person) => person.id !== people.nour.id).map((person) => person.id));
    },
  };
  let room;

  before(async () => {
    if (SKIP) return;
    chat.setWatch(host);
    room = (await call(people.sara, 'POST', '/conversations', { kind: 'group', title: 'Sales', memberIds: [people.omar.id, people.nour.id] })).body.conversation;
    await call(people.sara, 'PATCH', `/conversations/${room.id}/members/${people.nour.id}`, { role: 'admin' });
  });
  after(() => chat?.setWatch(null));

  test('work said in a group reaches the person it is for and the management, as a proposal; chit-chat and the sender do not', async () => {
    await call(people.sara, 'POST', `/conversations/${room.id}/messages`, { body: 'صباح الخير يا جماعة' });
    await call(people.sara, 'POST', `/conversations/${room.id}/messages`, { body: 'يا عمر محتاجين التقرير قبل بكرة الساعة ٢' });
    await settle(400);
    assert.equal(detected.length, 1, 'only the message with work words is read by the model');
    assert.ok(detected[0].members.includes(people.omar.id));
    const forOmar = (await assistantThread(people.omar)).find((entry) => entry.meta.groupAlert);
    assert.equal(forOmar.meta.template, 'proposal');
    assert.equal(forOmar.meta.proposal.title, 'تقرير المبيعات');
    assert.deepEqual(forOmar.meta.proposal.assigneeIds, [people.omar.id]);
    assert.match(forOmar.meta.proposal.note, /شكلها مهمة عليك/);
    assert.equal(forOmar.meta.groupAlert.conversationId, room.id);
    assert.ok((await assistantThread(people.admin)).some((entry) => entry.meta.groupAlert), 'a workspace admin hears of it');
    assert.ok(!(await assistantThread(people.nour)).some((entry) => entry.meta.groupAlert), 'a moderator who turned group alerts off does not');
    assert.ok(!(await assistantThread(people.sara)).some((entry) => entry.meta.groupAlert), 'the sender is not told about their own message');
  });

  test('@مساعد in a group: the message goes to the asker’s own Mosaed chat, and the group only hears it was taken', async () => {
    const body = `<@qodo-chat-assistant> اعمل دي مهمة لعمر: تحديث شيت العملاء`;
    await call(people.sara, 'POST', `/conversations/${room.id}/messages`, { body });
    await settle(400);
    const mine = (await assistantThread(people.sara)).find((entry) => entry.meta.about?.conversationId === room.id);
    assert.ok(mine, 'the request is in Sara’s own Mosaed chat');
    assert.equal(mine.senderId, people.sara.id);
    assert.match(mine.body, /من «Sales» — أنا كتبت:/);
    assert.match(mine.body, /اعمل دي مهمة لعمر: تحديث شيت العملاء/);
    assert.match(mine.body, /سجّلها تاسك على طول بـ create_task/, 'a mention about work is recorded as a task, not just suggested');
    const groupPage = (await call(people.omar, 'GET', `/conversations/${room.id}/messages`)).body.messages;
    assert.ok(groupPage.some((entry) => entry.senderId === ASSISTANT_ID && /بعتلك التفاصيل على الخاص/.test(entry.body)));
  });

  test('«اسأل مساعد» on any message sends it with what came before; outsiders cannot', async () => {
    const target = (await call(people.omar, 'POST', `/conversations/${room.id}/messages`, { body: 'الحملة الجديدة محتاجة تصميمين' })).body.message;
    const asked = await call(people.nour, 'POST', `/conversations/${room.id}/messages/${target.id}/ask`, {});
    assert.equal(asked.status, 200);
    const request = (await assistantThread(people.nour)).find((entry) => entry.id === asked.body.messageId);
    assert.match(request.body, /Omar كتب:\n«الحملة الجديدة محتاجة تصميمين»/);
    assert.match(request.body, /اللي قبلها:/);
    assert.equal((await call(people.hana, 'POST', `/conversations/${room.id}/messages/${target.id}/ask`, {})).status, 404);
  });

  test('writing to someone on leave today: one line for both, once a day', async () => {
    const direct = (await call(people.omar, 'POST', '/conversations/direct', { userId: people.hana.id })).body.conversation;
    await call(people.omar, 'POST', `/conversations/${direct.id}/messages`, { body: 'يا هنا محتاج الملف' });
    await call(people.omar, 'POST', `/conversations/${direct.id}/messages`, { body: 'لو فاضية' });
    await settle(300);
    const page = (await call(people.hana, 'GET', `/conversations/${direct.id}/messages`)).body.messages;
    const notices = page.filter((entry) => entry.kind === 'system' && entry.meta.event === 'away');
    assert.equal(notices.length, 1);
    assert.deepEqual(notices[0].meta.targetIds, [people.hana.id]);
    assert.deepEqual(notices[0].meta.away, { until: '2026-12-12', half: false });
    assert.equal(detected.some((entry) => /الملف/.test(entry.text)), false, 'direct chats are never read for work');
  });

  test('«اعملها تاسك» on a message: Mosaed fills the form — who, by when — and creates nothing', async () => {
    const said = (await call(people.sara, 'POST', `/conversations/${room.id}/messages`, { body: 'عمر ابعت التقرير' })).body.message;
    await settle(200);
    const before = detected.length;
    const drafted = await call(people.nour, 'POST', `/conversations/${room.id}/messages/${said.id}/task-draft`, {});
    assert.equal(drafted.status, 200);
    assert.deepEqual(
      [drafted.body.ai, drafted.body.title, drafted.body.assigneeIds, drafted.body.dueDate],
      [true, 'تقرير المبيعات', [people.omar.id], '2026-12-10']
    );
    assert.equal(detected.length, before + 1);
    assert.equal(detected.at(-1).asked, true, 'the model is told the person asked for a task');
    const tasks = (await call(people.omar, 'GET', '/tasks')).body.tasks.filter((task) => task.title === 'تقرير المبيعات');
    assert.equal(tasks.length, 0, 'a draft creates nothing');
    assert.equal((await call(people.hana, 'POST', `/conversations/${room.id}/messages/${said.id}/task-draft`, {})).status, 404, 'outsiders cannot');
  });

  test('«اعملها تاسك» works in a direct chat too (the person asked), and without the model it keeps the words', async () => {
    const direct = (await call(people.sara, 'POST', '/conversations/direct', { userId: people.omar.id })).body.conversation;
    const said = (await call(people.sara, 'POST', `/conversations/${direct.id}/messages`, { body: 'راجع عرض السعر بتاع شركة النور' })).body.message;
    const drafted = await call(people.omar, 'POST', `/conversations/${direct.id}/messages/${said.id}/task-draft`, {});
    assert.equal(drafted.status, 200);
    assert.equal(drafted.body.ai, false, 'the stub model found no work words here');
    assert.equal(drafted.body.title, 'راجع عرض السعر بتاع شركة النور');
    chat.setWatch(null);
    try {
      const plain = await call(people.omar, 'POST', `/conversations/${direct.id}/messages/${said.id}/task-draft`, {});
      assert.deepEqual([plain.status, plain.body.ai, plain.body.title], [200, false, 'راجع عرض السعر بتاع شركة النور']);
    } finally {
      chat.setWatch(host);
    }
  });
});

describe('Qodo Chat — notifications and live events', { skip: SKIP }, () => {
  test('the alert rule: mute silences, mentions and replies break through, none means none', () => {
    const base = { conversation: { kind: 'group' }, message: { mentions: [], mentionAll: false }, recipientId: 'r' };
    const member = (extra) => ({ notify_level: 'all', muted_until: null, ...extra });
    assert.equal(decideAlert({ ...base, member: member() }), 'message');
    assert.equal(decideAlert({ ...base, member: member({ muted_until: new Date(Date.now() + 60_000) }) }), null);
    assert.equal(
      decideAlert({ ...base, member: member({ muted_until: new Date(Date.now() + 60_000) }), message: { mentions: ['r'], mentionAll: false } }),
      'mention'
    );
    assert.equal(decideAlert({ ...base, member: member({ notify_level: 'mentions' }), replyToSenderId: 'r' }), 'reply');
    assert.equal(decideAlert({ ...base, member: member({ notify_level: 'mentions' }) }), null);
    assert.equal(decideAlert({ ...base, member: member({ notify_level: 'none' }), message: { mentions: ['r'], mentionAll: true } }), null);
    assert.equal(decideAlert({ ...base, conversation: { kind: 'direct' }, member: member({ notify_level: 'mentions' }) }), 'message');
  });

  test('an offline recipient is pushed; an online one gets a live event instead', async () => {
    const room = (await call(people.sara, 'POST', '/conversations/direct', { userId: people.hana.id })).body.conversation;
    pushes.length = 0;
    await call(people.sara, 'POST', `/conversations/${room.id}/messages`, { body: 'are you free?' });
    await settle();
    assert.ok(pushes.some((entry) => entry.to === people.hana.id && entry.body === 'are you free?'));

    const live = stream(people.hana);
    await live.ready;
    pushes.length = 0;
    await call(people.sara, 'POST', `/conversations/${room.id}/messages`, { body: 'ping' });
    await settle(500);
    live.close();
    assert.ok(live.events.some((event) => event.name === 'message.created' && event.data.message.body === 'ping'));
    assert.ok(live.events.some((event) => event.name === 'notify' && event.data.body === 'ping'));
    assert.equal(pushes.filter((entry) => entry.to === people.hana.id).length, 0);
    // Delivered to Hana's open stream → Sara's message shows delivered.
    const detail = await call(people.sara, 'GET', `/conversations/${room.id}`);
    const hana = detail.body.members.find((entry) => entry.userId === people.hana.id);
    assert.equal(hana.lastDeliveredSeq, detail.body.conversation.lastSeq);
  });

  test('a muted group stays quiet, except for a mention, which also reaches the bell', async () => {
    const room = (await call(people.sara, 'POST', '/conversations', { kind: 'group', title: 'Noisy', memberIds: [people.nour.id] })).body.conversation;
    await call(people.nour, 'PATCH', `/conversations/${room.id}/me`, { mutedUntil: 'forever' });
    pushes.length = 0;
    inbox.length = 0;
    await call(people.sara, 'POST', `/conversations/${room.id}/messages`, { body: 'chatter' });
    await settle();
    assert.equal(pushes.filter((entry) => entry.to === people.nour.id).length, 0);
    await call(people.sara, 'POST', `/conversations/${room.id}/messages`, { body: `need you <@${people.nour.id}>` });
    await settle();
    assert.equal(pushes.filter((entry) => entry.to === people.nour.id).length, 1);
    assert.ok(inbox.some((entry) => entry.to === people.nour.id && entry.type === 'chat.mention'));
    const unread = await call(people.nour, 'GET', '/unread');
    assert.ok(unread.body.mentions >= 1);
  });

  test('do-not-disturb drops alerts but keeps the unread count', async () => {
    const room = (await call(people.omar, 'POST', '/conversations/direct', { userId: people.nour.id })).body.conversation;
    await call(people.nour, 'PATCH', '/settings', { dndUntil: new Date(Date.now() + 3600_000).toISOString() });
    pushes.length = 0;
    await call(people.omar, 'POST', `/conversations/${room.id}/messages`, { body: 'late night' });
    await settle();
    assert.equal(pushes.filter((entry) => entry.to === people.nour.id).length, 0);
    const list = await call(people.nour, 'GET', '/conversations');
    assert.equal(list.body.conversations.find((entry) => entry.id === room.id).unread, 1);
    await call(people.nour, 'PATCH', '/settings', { dndUntil: null });
  });

  test('outsiders receive no events about a conversation they are not in', async () => {
    const room = (await call(people.sara, 'POST', '/conversations/direct', { userId: people.omar.id })).body.conversation;
    const outsider = stream(people.nour);
    await outsider.ready;
    await call(people.sara, 'POST', `/conversations/${room.id}/messages`, { body: 'secret' });
    await settle(300);
    outsider.close();
    assert.ok(!outsider.events.some((event) => JSON.stringify(event.data ?? {}).includes('secret')));
  });
});

describe('Qodo Chat — audit log', { skip: SKIP }, () => {
  test('is append-only in the database itself', async () => {
    await assert.rejects(chat.db.query('UPDATE qodo_chat.audit SET action = $1', ['tampered']), /append-only/);
    await assert.rejects(chat.db.query('DELETE FROM qodo_chat.audit'), /append-only/);
  });

  test('is for administrators, and does not name private rooms', async () => {
    assert.equal((await call(people.sara, 'GET', '/admin/audit')).status, 403);
    const log = await call(people.admin, 'GET', '/admin/audit');
    const groupRows = log.body.entries.filter((entry) => entry.conversationKind === 'group');
    assert.ok(groupRows.length > 0);
    assert.ok(groupRows.every((entry) => entry.conversationTitle === null));
  });
});

describe('Qodo Chat — standalone accounts', { skip: SKIP }, () => {
  let standalone;
  let app;
  let host;

  before(async () => {
    if (SKIP) return;
    const env = {
      CHAT_ORG_ID: 'solo',
      CHAT_SESSION_SECRET: 'x'.repeat(32),
      CHAT_SSO_SECRET: 'y'.repeat(32),
      CHAT_ADMIN_EMAIL: 'boss@solo.test',
      CHAT_ADMIN_PASSWORD: 'correct-horse',
    };
    standalone = createChatModule({
      adapter: createStandaloneAdapter(env),
      databaseUrl: database.url,
      aiProvider: null,
      log: { log() {}, warn() {}, error: console.error },
    });
    await standalone.start();
    const expressApp = express();
    expressApp.use(cookieParser());
    expressApp.use('/api/chat', standalone.router);
    await new Promise((resolve) => {
      app = expressApp.listen(0, '127.0.0.1', resolve);
    });
    host = `http://127.0.0.1:${app.address().port}/api/chat`;
  });

  after(async () => {
    if (app) await new Promise((resolve) => app.close(resolve));
    if (standalone) await standalone.stop();
  });

  const post = (path, body, cookie) =>
    fetch(`${host}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });

  test('signs in the first administrator, and refuses a wrong password the same way as no account', async () => {
    const wrong = await post('/auth/login', { email: 'boss@solo.test', password: 'nope' });
    const missing = await post('/auth/login', { email: 'ghost@solo.test', password: 'nope' });
    assert.equal(wrong.status, 401);
    assert.deepEqual(await wrong.json(), await missing.json());
    const ok = await post('/auth/login', { email: 'boss@solo.test', password: 'correct-horse' });
    assert.equal(ok.status, 200);
    const cookie = ok.headers.get('set-cookie').split(';')[0];
    const boot = await fetch(`${host}/bootstrap`, { headers: { Cookie: cookie } }).then((response) => response.json());
    assert.equal(boot.me.isAdmin, true);
    assert.equal(boot.capabilities.mode, 'standalone');
  });

  test('a disabled account loses the session it already holds', async () => {
    const admin = (await post('/auth/login', { email: 'boss@solo.test', password: 'correct-horse' })).headers.get('set-cookie').split(';')[0];
    const created = await post('/admin/accounts', { email: 'emp@solo.test', name: 'Employee', password: 'password-123' }, admin);
    assert.equal(created.status, 201);
    const { account } = await created.json();
    const employee = (await post('/auth/login', { email: 'emp@solo.test', password: 'password-123' })).headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(`${host}/bootstrap`, { headers: { Cookie: employee } })).status, 200);
    await fetch(`${host}/admin/accounts/${account.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: admin },
      body: JSON.stringify({ status: 'disabled' }),
    });
    await settle(5100); // past the five-second session cache
    assert.equal((await fetch(`${host}/bootstrap`, { headers: { Cookie: employee } })).status, 401);
  });

  test('single sign-on from the workspace creates the account on first arrival', async () => {
    const { SignJWT } = await import('jose');
    const token = await new SignJWT({ email: 'new.hire@solo.test', name: 'New Hire', role: 'member' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('ws-1')
      .setIssuer('engosoft-workspace')
      .setAudience('chat')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('y'.repeat(32)));
    const ok = await post('/auth/sso', { token });
    assert.equal(ok.status, 200);
    const wrongAudience = await new SignJWT({ email: 'x@solo.test' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('engosoft-workspace')
      .setAudience('hr')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('y'.repeat(32)));
    assert.equal((await post('/auth/sso', { token: wrongAudience })).status, 401);
  });
});
