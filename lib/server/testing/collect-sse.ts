export interface SeenEvent { event: string; at: number; data: unknown }

/** Reads an SSE response in the background; `seen` fills with its events and the moments they came at. */
export function collectSse(res: Response): { seen: SeenEvent[]; cancel: () => void } {
  const seen: SeenEvent[] = [];
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  void (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      for (const frame of decoder.decode(value).split("\n\n").filter(Boolean)) {
        const [head, data] = frame.split("\n");
        if (head.startsWith("event: ")) seen.push({ event: head.slice(7), at: Date.now(), data: JSON.parse(data.slice(6)) });
      }
    }
  })();
  return { seen, cancel: () => void reader.cancel() };
}
