import { messageReceive } from '@temari/contracts';
import { receiveMessage } from '../conversations/receive.ts';
import type { Handler } from '../pipeline.ts';

export const messageReceiveHandler: Handler = async (tx, input, ctx) => {
  return receiveMessage(tx, messageReceive.input.parse(input), ctx);
};
