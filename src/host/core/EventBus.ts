import { Listeners } from './Listeners.js';
import type { EventChannel } from './services.js';

type Handler = (payload: unknown, from: string) => void;

/** Observer: topics are the subjects, handlers the observers. */
export class EventBus implements EventChannel {
  private readonly handlers = new Listeners<Handler>();

  publish(topic: string, payload: unknown, from: string): void {
    for (const handler of this.handlers.of(topic)) {
      handler(payload, from);
    }
  }

  subscribe(topic: string, handler: Handler): () => void {
    return this.handlers.add(topic, handler);
  }
}
