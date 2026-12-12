import { Listeners } from './Listeners.js';
import type { ListenerErrorReporter } from './Listeners.js';
import type { EventChannel } from './services.js';

type Handler = (payload: unknown, from: string) => void;

/**
 * Observer: topics are the subjects, handlers the observers.
 * A handler that throws is reported with its topic and publisher, never the
 * payload, and does not stop the handlers after it.
 */
export class EventBus implements EventChannel {
  private readonly handlers: Listeners<Handler>;

  constructor(report?: ListenerErrorReporter) {
    this.handlers = new Listeners<Handler>(report);
  }

  publish(topic: string, payload: unknown, from: string): void {
    this.handlers.notify(topic, `event "${topic}" from ${from}`, payload, from);
  }

  subscribe(topic: string, handler: Handler): () => void {
    return this.handlers.add(topic, handler);
  }
}
