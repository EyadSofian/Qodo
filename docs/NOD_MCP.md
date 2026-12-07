# MCP endpoint for Nod

`POST /api/mcp` is a stateless MCP server (Streamable HTTP, JSON responses) for outside agents such as Nod. It offers the workspace assistant's own tools from `server/assistant/tools.js`, so permissions are checked exactly as in the in-app assistant.

## Who Nod acts as

Calls run as one real workspace account, named by `NOD_MCP_USER_EMAIL`. Nod sees and changes only what that account can. Create a dedicated account (for example `nod@engosoft.com`) and give it only the departments and apps Nod should reach. Disabling the account stops the endpoint at once.

## Tools

Reads: `list_projects`, `project_health`, `project_overdue_work`, `project_workload`, `list_apps`, `list_departments`, `search_tasks`, `task_summary`, `decision_brief`, `list_team`, `recent_activity`, `insights_metrics`, `support_metrics`.

HR people questions: `hr_employee_profile` takes an HR code or a name (Arabic or English) and returns one person's profile — job, department, manager, hiring date, today at the fingerprint device (first in, last out, in the office now), the period's attendance with approved Odoo leave taken out of absence (unexcused absences, late days and minutes, early leave, missing punches, average arrival and hours, overtime) and leave balances, approved, upcoming and pending requests. Several matches come back as a list to choose from. `hr_attendance_today` lists who is on time, late, absent, on leave or away, and not in yet, on one day, optionally for one department. Both belong to the HR section of a scoped key. See `docs/HR_V2_ARCHITECTURE.md` §19.

Full reads of every module: `qodo_list_endpoints` lists every GET route read from the live router (HR, recruitment, offers, KPI, tasks, projects, learning production, events, calendar, management, booking, offices, prices, users, activity), and `qodo_get` returns the full JSON of one, paged when large. Left out: Qodo Mail and chat (owner's decision, 2026-11-25), sign-in, invitations, push, live streams and file downloads (`server/mcpCatalog.js`). `qodo_get` calls this server over loopback as the MCP account (`server/internalCaller.js`: a random per-process key, accepted only from 127.0.0.1), so each route's own permission checks apply and no session is created.

Action: `create_task`. In the app the assistant waits for a Confirm click; over MCP, Nod's own approval check takes that place.

## Personal keys (Settings → MCP keys)

Admins create one key per person or agent. Each key names, per dashboard (Qodo, Insights Hub, Mobde3), everything, nothing or a list of sections (HR, KPI, tasks, projects…; ads & campaigns, CRM, sales, P&L; analytics, calendar, content, team), whether actions are allowed, and an optional expiry. Only the SHA-256 hash is stored; the key is shown once. Revoking stops it on the next request.

Enforcement is in Qodo (`server/mcpScopes.js`), before anything is forwarded: tools outside the scope are not listed, listings are filtered, and `*_get` / `insights_read` calls are checked against the sections' paths and surfaces. Anything no section claims is refused when a dashboard is restricted. Every call records the key's name in the activity log (Settings → Activity → MCP requests).

`NOD_MCP_TOKEN` still works as the full-access master key; rotate it in Railway to stop it.

## The person's message

MCP carries tool calls only, never the chat. So every tool in `/api/mcp` also asks for `user_message`: the message the person wrote that led to the call, word for word. It is logged with the call (up to 4,000 characters) and shown under the entry in Settings → Activity → MCP requests. It is removed before the tool runs or is forwarded, so Insights Hub and Mobde3 never receive it. Answers are still not stored.

Personal keys must send it: a call without it is refused (and logged) with a note telling the agent to add it. The `NOD_MCP_TOKEN` master key may leave it out. The text is what the agent reports; the server cannot compare it with the real chat.

Anyone whose key can read the activity log (Qodo: all, or "Team, apps and activity log") can read these messages, other people's included.

## One endpoint for every dashboard

`/api/mcp` also lists and forwards the tools of the Insights Hub and Mobde3 (Social Pulse) MCP servers (`server/mcpGateway.js`), so Nod needs one URL and one token. Set on Railway:

- `INSIGHTS_MCP_TOKEN`: the Insights Hub `NOD_MCP_TOKEN`. The URL defaults to `INSIGHTS_HUB_URL` + `/api/mcp`; override with `INSIGHTS_MCP_URL`.
- `PULSE_MCP_URL` (`https://web-production-d07de.up.railway.app/api/mcp`) and `PULSE_MCP_TOKEN`: the Mobde3 `NOD_MCP_TOKEN`.
- `BIBO_MCP_URL` (`https://ai-production-293e5171.up.railway.app/mcp`) and `BIBO_MCP_TOKEN`: a BiBo AI key (`python -m bibo_ai.keys create <business_id> qodo-gateway` on the BiBo `ai` service). Adds `bibo_find_employee`, `bibo_employee_now`, `bibo_employee_day`, `bibo_employee_period` and `bibo_team_day`: what an employee is doing now, how their day or a period went (active and idle time, apps and websites, focus on their Odoo job) with a written assessment. Personal keys reach them through the **BiBo → Employee productivity** section.

An upstream that is not set or not answering contributes no tools; the workspace tools keep working. Tool lists are cached for five minutes.

## Enable it

1. Generate a token: `openssl rand -base64 32`.
2. On Railway set `NOD_MCP_TOKEN`, `NOD_MCP_USER_EMAIL` and optionally `NOD_MCP_LANG` (`ar` or `en`), then redeploy. Without the first two the endpoint answers 503.
3. In Nod: **Apps → Connect MCP**, name `Engosoft Workspace (Qodo)`, URL `https://<workspace host>/api/mcp`, choose an access token and paste the same value.

The route is mounted before the session-cookie and HR-workspace guards, because it authenticates with the bearer token instead.

## Tasks from meetings (Minutes)

Minutes, the meeting recorder, sends action items here with `create_task` over the same endpoint. Give it a personal key (Settings → MCP keys) with the Qodo **tasks** section and actions allowed, and an account that can assign across departments.

`create_task` accepts, besides the fields the assistant uses:

- `assigneeEmail`: preferred when known. `assigneeName` matches Arabic and English letter variants («إياد» and «اياد» are the same name) and prefers an exact name over a partial one.
- No `department`: the task goes on the assignee's own board, so a meeting task for someone in Sales lands on the Sales board. The usual `canUseDepartment` and `canAssignUser` checks still apply.
- `externalRef`: Minutes sends `minutes:<its task id>`. A second call with the same value returns the existing task with `duplicate: true` instead of creating another one, so retries are safe.
- `source`: `{ system, meetingId, meetingTitle, url, quote, spokenBy }`, stored on the task and returned by `search_tasks`. Only `http(s)` links are kept.

`user_message` carries the words spoken in the meeting that created the task, so the activity log shows them.

On the Minutes side set `QODO_MCP_URL=https://<workspace host>/api/mcp`, `QODO_MCP_TOKEN=<the key>` and optionally `QODO_APP_URL` for links back to the board.
