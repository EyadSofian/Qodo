/**
 * Which days each person actually opened Qodo. `attachUser` calls
 * `notePresence` for a signed-in browser whose page is on screen (the client
 * says so with VISIBLE_HEADER, so a forgotten background tab does not count);
 * server/index.js sets where it is written (server/chat/oversight.js).
 */
import { VISIBLE_HEADER } from './chat/oversight.js';

let recorder = null;
export function setPresenceRecorder(fn) {
  recorder = fn;
}
export function notePresence(req, user) {
  if (recorder && req.headers?.[VISIBLE_HEADER] === '1') void Promise.resolve(recorder(user)).catch(() => {});
}
