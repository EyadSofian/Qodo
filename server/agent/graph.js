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
 * Keep the latest messages without splitting a tool call from its results:
 * the window always starts at a HumanMessage.
 */
export function trimHistory(messages, limit = HISTORY_MESSAGES) {
  if (messages.length <= limit) return messages;
  let start = messages.length - limit;
  while (start < messages.length && !(messages[start] instanceof HumanMessage || messages[start]?._getType?.() === 'human')) start += 1;
  return start < messages.length ? messages.slice(start) : messages.slice(-1);
}

export function buildAgentGraph({ model, tools, writeNames, systemPrompt, checkpointer, maxSteps = MAX_STEPS }) {
  const writes = new Set(writeNames);
  const bound = tools.length ? model.bindTools(tools) : model;
  const toolNode = new ToolNode(tools, { handleToolErrors: true });

  async function agent(state) {
    const response = await bound.invoke([new SystemMessage(systemPrompt), ...trimHistory(state.messages)]);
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
          'وصلت للحد الأقصى من الخطوات في الطلب ده قبل ما أكمّل. قولّي تحب أركّز على أنهي جزء وأكمّل منه. / I reached the step limit for this request before finishing — tell me which part to focus on and I will continue.'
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
