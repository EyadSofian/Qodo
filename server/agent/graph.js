/**
 * The Qodo agent: a LangGraph state machine.
 *
 *   START → agent ──(no tool calls)──────────────────────────────▶ END
 *             │ ──(only reads)────────▶ tools ──▶ agent
 *             │ ──(any write)──▶ approve ──(confirmed)──▶ tools ──▶ agent
 *             │                         └──(declined)──▶ agent (told it was declined)
 *             └──(step budget spent)──▶ stop ──▶ END
 *
 * - `agent` calls the model with the system prompt, the trimmed history and
 *   every tool this person may use (bound per request, see ./tools.js).
 * - `tools` runs the model's tool calls in parallel (LangGraph's ToolNode).
 * - `approve` pauses the run with `interrupt()` before anything that changes
 *   data or messages a person; the run is stored by the checkpointer and
 *   resumed with `Command({ resume: { approved } })` on the same thread. Write
 *   tools are idempotent per tool-call id, so the node re-running on resume
 *   never duplicates a side effect.
 * - `stop` closes a run that hit the step budget with an honest message,
 *   answering every pending tool call so the thread stays valid.
 *
 * State is the message list (with LangGraph's append reducer) plus a step
 * counter for the current turn.
 */

import { Annotation, Command, END, MessagesAnnotation, START, StateGraph, interrupt } from '@langchain/langgraph';
import { ToolNode } from '@langchain/langgraph/prebuilt';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';

export const MAX_STEPS = 12;
/** Model context: the newest messages, cut only at a person's message. */
const HISTORY_MESSAGES = 40;

export const AgentState = Annotation.Root({
  ...MessagesAnnotation.spec,
  /** Model calls in the current turn; reset when a new person message arrives. */
  steps: Annotation({ reducer: (_current, next) => next, default: () => 0 }),
});

/**
 * Tool results from earlier turns, cut to this many characters. They were read
 * and answered already; resent whole they are most of what every later model
 * call pays for (a dashboard reply runs to 24 000 characters). The current
 * turn's results stay whole. AGENT_HISTORY_TOOL_CHARS overrides; 0 keeps all.
 */
const OLD_TOOL_CHARS = Number.isFinite(Number(process.env.AGENT_HISTORY_TOOL_CHARS)) && process.env.AGENT_HISTORY_TOOL_CHARS !== ''
  ? Number(process.env.AGENT_HISTORY_TOOL_CHARS)
  : 1500;

const isHuman = (message) => message instanceof HumanMessage || message?._getType?.() === 'human';
const isTool = (message) => message instanceof ToolMessage || message?._getType?.() === 'tool';

/**
 * Keep the latest messages without splitting a tool call from its results:
 * the window always starts at a HumanMessage. Tool results before the latest
 * person message are shortened (see OLD_TOOL_CHARS).
 */
export function trimHistory(messages, limit = HISTORY_MESSAGES, { oldToolChars = OLD_TOOL_CHARS } = {}) {
  let window = messages;
  if (messages.length > limit) {
    let start = messages.length - limit;
    while (start < messages.length && !isHuman(messages[start])) start += 1;
    window = start < messages.length ? messages.slice(start) : messages.slice(-1);
  }
  if (!oldToolChars) return window;
  let lastHuman = -1;
  for (let i = window.length - 1; i >= 0; i -= 1) {
    if (isHuman(window[i])) {
      lastHuman = i;
      break;
    }
  }
  return window.map((message, index) => {
    if (index >= lastHuman || !isTool(message) || typeof message.content !== 'string' || message.content.length <= oldToolChars) return message;
    return new ToolMessage({
      tool_call_id: message.tool_call_id,
      name: message.name,
      content: `${message.content.slice(0, oldToolChars)}\n…[earlier result shortened — call the tool again if you need more of it]`,
    });
  });
}

export function buildAgentGraph({ model, tools, writeNames, systemPrompt, checkpointer, maxSteps = MAX_STEPS, onUsage }) {
  const writes = new Set(writeNames);
  const bound = tools.length ? model.bindTools(tools) : model;
  const toolNode = new ToolNode(tools, { handleToolErrors: true });

  async function agent(state) {
    const response = await bound.invoke([new SystemMessage(systemPrompt), ...trimHistory(state.messages)]);
    // Token metering (./usage.js); never allowed to break the answer.
    if (onUsage) Promise.resolve().then(() => onUsage(response)).catch(() => {});
    return { messages: [response], steps: state.steps + 1 };
  }

  function afterAgent(state) {
    const last = state.messages.at(-1);
    const calls = last?.tool_calls ?? [];
    if (calls.length === 0) return END;
    if (state.steps >= maxSteps) return 'stop';
    return calls.some((call) => writes.has(call.name)) ? 'approve' : 'tools';
  }

  async function approve(state) {
    const last = state.messages.at(-1);
    const actions = (last.tool_calls ?? [])
      .filter((call) => writes.has(call.name))
      .map((call) => ({ id: call.id, name: call.name, args: call.args }));
    // Pauses here; the value passed to Command({ resume }) is returned.
    const decision = interrupt({ type: 'confirm', actions });
    if (decision?.approved === true) return new Command({ goto: 'tools' });
    return new Command({
      goto: 'agent',
      update: {
        messages: (last.tool_calls ?? []).map(
          (call) =>
            new ToolMessage({
              tool_call_id: call.id,
              name: call.name,
              content: writes.has(call.name)
                ? JSON.stringify({ declined: true, note: 'The person declined this action. Do not retry it; ask what they would like instead.' })
                : JSON.stringify({ skipped: true, note: 'Not run: it belonged to a step the person declined.' }),
            })
        ),
      },
    });
  }

  async function stop(state) {
    const last = state.messages.at(-1);
    return {
      messages: [
        ...(last.tool_calls ?? []).map(
          (call) => new ToolMessage({ tool_call_id: call.id, name: call.name, content: JSON.stringify({ skipped: true, note: 'Step budget reached.' }) })
        ),
        new AIMessage(
          'وصلت للحد الأقصى من الخطوات في الطلب ده قبل ما أكمّل. قولّي تحب أركّز على أنهي جزء وأكمّل منه.'
        ),
      ],
    };
  }

  return new StateGraph(AgentState)
    .addNode('agent', agent)
    .addNode('tools', toolNode)
    .addNode('approve', approve, { ends: ['tools', 'agent'] })
    .addNode('stop', stop)
    .addEdge(START, 'agent')
    .addConditionalEdges('agent', afterAgent, ['tools', 'approve', 'stop', END])
    .addEdge('tools', 'agent')
    .addEdge('stop', END)
    .compile({ checkpointer });
}
