// The order book Web Worker (PRD §6): the Bybit socket, the book and the bins live here, off the drawing thread
import { createBookHost, type BookRequest } from "./book-host";

const scope = self as unknown as { onmessage: ((ev: MessageEvent<BookRequest>) => void) | null; postMessage: (m: unknown) => void };
const handle = createBookHost((reply) => scope.postMessage(reply));
scope.onmessage = (ev) => handle(ev.data);
