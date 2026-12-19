import { useLayoutEffect, useRef, type UIEvent } from 'react';

type MessageLike = { id: string };

/** Keeps the newest message in view while the reader is within 80px of the bottom. */
export function useMessageScroll(messages: MessageLike[]) {
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const previous = useRef<{ first?: string; last?: string; height: number }>({ height: 0 });

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (messages.length === 0) {
      previous.current = { height: element.scrollHeight };
      return;
    }
    const first = messages[0]!.id;
    const last = messages[messages.length - 1]!.id;
    if (!previous.current.last) {
      element.scrollTop = element.scrollHeight;
    } else if (first !== previous.current.first && last === previous.current.last) {
      // Older messages were prepended: keep the reader where they were.
      element.scrollTop += element.scrollHeight - previous.current.height;
    } else if (last !== previous.current.last && atBottom.current) {
      element.scrollTop = element.scrollHeight;
    }
    previous.current = { first, last, height: element.scrollHeight };
  }, [messages]);

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
  };

  return { scroller, onScroll };
}
