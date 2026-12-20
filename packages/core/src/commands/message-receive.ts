import { messageReceive } from '@temari/contracts';
import { receiveMessage } from '../conversations/receive.ts';
import type { Handler } from '../pipeline.ts';

export const messageReceiveHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageReceive.input.parse(input);
  return receiveMessage(tx, parsed, ctx);
};
