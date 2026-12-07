/**
 * Where agent threads are kept: Postgres (schema `qodo_agent`) when a database
 * is configured, memory otherwise. One per process; tables are created on
 * first use.
 */

import { MemorySaver } from '@langchain/langgraph';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';

let checkpointerPromise = null;

export function agentCheckpointer() {
  checkpointerPromise ??= (async () => {
    const url = process.env.AGENT_DATABASE_URL || process.env.DATABASE_URL || process.env.CHAT_DATABASE_URL;
    if (!url) return new MemorySaver();
    try {
      const saver = PostgresSaver.fromConnString(url, { schema: 'qodo_agent' });
      await saver.setup();
      return saver;
    } catch (error) {
      console.warn('[agent] Postgres checkpointer unavailable, using memory:', error?.message);
      return new MemorySaver();
    }
  })();
  return checkpointerPromise;
}
