# Mosaed on Wakeelk

Mosaed («مساعد») can run its model loop on Wakeelk instead of the in-house LangGraph agent. Everything else stays in Qodo. The switch is `MOSAED_BACKEND`; the default, `local`, changes nothing.

```
«مساعد» app / Qodo Chat / Telegram
        │  /api/agent-bridge/turn  (unchanged contract)
        ▼
Qodo  chatAgent.turn ── quick answers («مهامي»، «رصيد اجازاتي»، «بصمتي»، «تفاصيل X») ── no model, no Wakeelk
        │ router (wantsLite, check-in waiting)
        ├── MOSAED_BACKEND=local ──▶ in-house LangGraph agent (today)
        └── MOSAED_BACKEND=wakeelk ─▶ Wakeelk Bridge: agent "Mosaed" (gpt-6.1-terra) or "Mosaed (lite)" (gpt-6-luna)
                                          │ every tool call, with the per-turn credential header
                                          ▼
                                   Qodo /api/agent-tools/mcp[/dashboards] ── runs the tool as the employee
```

## What stays in Qodo

- The no-model answers, the lite/full router, the per-person queue, the rate limit, the typing indicator.
- Voice (transcription), groups and @مساعد, task detection in groups, seen-by, notifications, Telegram.
- The morning greeting and the day summary. They stay on the local composer: one small lite-model call per message with a template fallback. Sending an ADR-108 event to Wakeelk instead would run the main agent, which reads about 20 000 characters of instructions and 61 tool schemas, to write the same message. That costs more and gives the same output.
- Task reminders: a template, no model.
- **Every tool.** Wakeelk calls Qodo's tool endpoint. Qodo runs the same tool definitions the in-house agent binds, as the employee. The permission checks are the same, the department filter on the dashboards is the same, and the model reads the same output (`runToolCall`).

## Per-employee access (ADR-107)

- For each turn, Qodo mints a credential: `server/agent/wakeelk/credential.js`.
  - HS256, signed with the secret Qodo already holds: `MOSAED_TOOLS_SECRET`, else `SSO_SECRET`. Nothing is rotated.
  - Audience `qodo-agent-tools`. A bridge or sign-in token is never accepted for tools, and this credential is never accepted anywhere else.
  - It names the employee and the scope: `full`, `lite` (only the lite tools) or `read` (a scheduled report, no writes).
  - It lives 10 minutes at most, and never more than 15.
  - It is valid only while its own turn runs. Qodo forgets it when the turn ends, so a replayed credential is refused even inside its lifetime.
- The credential travels as `user.credential = { value, expiresAt }` in each Bridge message (ADR-107 §2). Wakeelk seals it, and each MCP entry sends it back as the header `X-Qodo-User-Token: { endUser: "credential" }`. The model never sees it.
- The person's context travels as the end-user attribute `qodo_context`, which ADR-107 renders as a `<user_context>` block before the message. The block is capped at 4 000 characters, so the context stays under 3 800 (a test checks this):
  - it is today's per-person prompt section, word for word, except:
    - the check-in's "How to run it" rules, the same for everyone, move into the agents' instructions;
    - an owner's 1 800-character permission list reads "all";
  - the time travels as the message's `metadata.now`;
  - what was said just before (a quick answer, the other agent's turn) fills the room left, newest first.

## Tool surface

| Endpoint | What | Who |
| --- | --- | --- |
| `POST /api/agent-tools/mcp` | MCP (Streamable HTTP, JSON): the 41 workspace tools | each employee gets what the in-house agent gives them |
| `POST /api/agent-tools/mcp/dashboards` | MCP: the 20 Insights Hub / Mobde3 / BiBo tools | owner: all of them; sales: 4 Insights; marketing: 4 Insights + 7 Mobde3; others: none (`departmentAccess.js`) |
| `GET /api/agent-tools/tools` | the person's tools as JSON | — |
| `POST /api/agent-tools/call/:name` | one tool, for a Wakeelk `http` tool | — |

Wakeelk shows the model each MCP tool as `<entry>_<tool>` (ADR-109 §1). The entries are `ws` (workspace) and `dash` (dashboards), so `search_tasks` becomes `ws_search_tasks`. Every tool name in the instructions and pinned descriptions is written that way, and the MCP endpoints rewrite tool names inside results the same way (for example a failing tool's `next:` hint). The model never meets a name it cannot call (`server/agent/wakeelk/names.js`).

The dashboards' schemas are pinned in `gateway-tools.pinned.json`, refreshed with `railway run --service Qodo -- node scripts/capture-gateway-tools.mjs`; `--check` fails when an upstream changed.

## The agents

Build the agent specs with `node scripts/wakeelk-mosaed.mjs build`. It writes `mosaed.agent.json` and `mosaed-lite.agent.json` from today's prompt (`prompt.js`, `chatAgent.js`), the tool list and the pinned dashboards. A test fails when the committed files are stale.

- **Main:** gpt-6.1-terra, reasoning medium, 12 model calls per turn, 180 s per turn.
  - Instructions are today's fixed rules, with two parts removed:
    - the dashboard panel's confirmation card, because Wakeelk only answers in chat;
    - the "Answers" section, which only repeated the "How you present" and "Numbers" sections. Its one unique line, «always Arabic», moved under "How you sound".
  - Result: 20 504 characters of instructions. Today's fixed part is 20 430: the two cuts save about 630 characters, and a short section explaining `qodo_context` takes about the same room. So the prompt is about the same length; the savings come from Wakeelk's prompt caching and from luna on the lite path, not from a shorter prompt. A deeper cut would need its own A/B eval: see the PR's open questions.
- **Lite:** gpt-6-luna, reasoning low, the 18 lite tools, today's lite rules.
- Neither agent ever uses Sol.
- **Approval: none.** Every action runs as soon as the person asks, including the owner's `pulse_create_draft` and `insights_refresh_data`. This was Eyad's decision on 2026-12-15 (no «موافق» in chat), and the in-house chat now does the same. So Mosaed does not depend on ADR-108 approvals.
- **Each MCP entry** pins every allowed tool: name, description, input schema in Wakeelk's subset and the SHA-256 of the listing (`server/agent/wakeelk/pin.js`, a port of Wakeelk's `pinTool`). So a turn never calls `tools/list`, and pinning needs no live credential.
  - `resultChars` is 24 000 (today's cap). `timeoutMs` is 180 000, which Eyad approved on 2026-12-15 for MCP and HTTP tools. It needs Wakeelk's raised egress limit: until that lands, `validate` against the ADR-109 branch reports it.
- **Validation:** `validate` checks both specs against Wakeelk's own schema.
  - ADR-109's branch accepts everything except the ADR-107 header value, which lives on ADR-107's branch; together they should pass.
  - Today's `main` drops both the pins and the header.

To push them, run:

```bash
node scripts/wakeelk-mosaed.mjs validate --wakeel=<checkout>
```

```bash
railway run --service Qodo -- node scripts/wakeelk-mosaed.mjs apply --dry-run
```

Then run `apply --publish`.

## Decisions (Eyad, 2026-12-15)

- No «موافق» in chat: every action runs at once, on both brains. Only the dashboard panel keeps its confirmation card.
- The assistant calls itself «مساعد» (Mosaed) in every prompt and agent spec. Qodo stays the workspace's name.
- Pilot: Eyad alone. `MOSAED_WAKEELK_USERS` = his Qodo account's e-mail.
- Wakeelk conversations start fresh. The in-house `qodo_agent` checkpoints are not migrated.
- A deeper prompt A/B comes later, once Mosaed is live on Wakeelk.

## Configuration (names only)

- **Qodo:**
  - `MOSAED_BACKEND=wakeelk`
  - `WAKEELK_BRIDGE_URL`
  - `WAKEELK_MOSAED_KEY`
  - `WAKEELK_MOSAED_LITE_KEY`
  - optional: `MOSAED_WAKEELK_USERS` (a pilot list of e-mails), `MOSAED_WAKEELK_FALLBACK=off`, `WAKEELK_TIMEOUT_MS`, `MOSAED_TOOLS_SECRET`
- **Apply script:**
  - `WAKEELK_API_URL`
  - `WAKEELK_API_TOKEN`
  - `WAKEELK_WORKSPACE_ID`
  - `WAKEELK_MOSAED_BOT_ID`
  - `WAKEELK_MOSAED_LITE_BOT_ID`

If a Wakeelk turn fails, the in-house agent answers the same turn. The exception is a turn in which a write tool already ran: answering it again could create the task twice, so the person gets the usual error message instead.

## What Wakeelk must provide first

1. **ADR-107 (EyadSofian/wakeel#321) and ADR-109 merged together.**
   - MCP `headers` take ADR-107's `{ endUser: "credential" }` value. ADR-109 says they share `ToolHeaderValue`, but its branch does not have the variant yet.
   - Until both are on `main`, `apply` would save specs that run every tool without the person's credential. Qodo then refuses each call with 401, safely: nothing leaks, but nothing works either.
2. **Tool time.**
   - A per-tool timeout of up to 180 s was approved by Eyad (2026-12-15) and is set in the specs.
   - Wakeelk's egress and the `timeoutMs` limit must allow it. Today `qodo_get` can take up to 120 s, and `insights_creatives` and the BiBo period reads up to 150 s.
3. **Approval over the Bridge (ADR-108): no longer needed.** Eyad decided on 2026-12-15 that no action waits for «موافق». The brain still reads a `waiting` turn correctly, in case an agent is ever given approval tools.
4. **The `<user_context>` block re-sent only for the part that changed.**
   - ADR-107 re-sends the whole block whenever anything in it changes. Mosaed's `metadata.now` changes every turn, so about 1 000 tokens of context would join the conversation's history on every turn.
   - Needed: re-send `user` and `message` separately, or give the model the current Cairo time another way. Until then Mosaed works, but each conversation's history grows faster than today.
5. **Nice to have.**
   - Tokens per turn in `TurnResult`, so `agentUsage` keeps metering per person.
   - A stop message when a turn runs out of model calls. Today that is the fixed Arabic message; a turn with `failed` status is answered locally.

## Eval

`wakeelk/eval/cases.json` holds 53 cases from real use:

- tasks, reminders, schedules, messages, check-ins, Telegram;
- sales, leads, courses, campaigns, Mobde3, BiBo, sales KPI;
- attendance, payroll status;
- permission denials (salary, payroll, BiBo, P&L, team day, sales for IT);
- Levantine, Gulf, Franco-Arabic, MSA and English phrasing.

`scripts/eval-mosaed.mjs` runs them three ways:

- **In-house baseline** (`eval/baseline.json`):
  - real model calls with production's model settings, keys injected by `railway run --service Qodo` (nothing stored on the Mac);
  - the real Qodo server in-process, with an invented team and the read-only dashboards;
  - cases that need real HR files, the KPI sheet, Telegram or the Projects DB are skipped there.
- **Wakeelk, model side** (`--backend=wakeelk-bridge`):
  - the same cases go straight to the Wakeelk test agents over the Bridge API, with the context and router Qodo uses; there is no model key on the Mac;
  - with `WAKEELK_API_*` set, tokens, models and tools come from the run log;
  - no tool credential is sent, because one is only good inside a turn Qodo runs. So this measures time, tokens, routing and tool choice, not the figures.
- **Wakeelk end to end**:
  - through a Qodo with this change deployed and `MOSAED_WAKEELK_USERS` listing the test people: `--target=https://<qodo> --people=owner:a@x,…`;
  - real tools and data, signed with `SSO_SECRET` like the «مساعد» app.
