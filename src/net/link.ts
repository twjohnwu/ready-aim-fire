// What the two-player mode needs of a connection, whatever carries it.

/** The two ends of a link: the host decides map and seed, and its state wins when the two differ. */
export type Role = 'host' | 'guest';

/**
 * One end of an open connection between two devices. Messages are plain JSON objects and arrive
 * complete, once and in the order they were sent. All but one kind are far below 1 kB; a repair of
 * the match (`snap`) is about 10 kB.
 */
export interface Link {
  /** Has to turn the message into text before it returns: the sender goes on to change it. Nothing happens once the link is closed. */
  send(message: object): void;
  /** Sets the one listener. Messages that came before are kept and handed to it. It gets parsed JSON. */
  onMessage(listener: (message: unknown) => void): void;
  /**
   * Sets the one listener for the end of the link: closed by the other side or lost. It is called once,
   * at once if the link has already ended, and not for this side's own close().
   */
  onClose(listener: () => void): void;
  /** What was sent before still reaches the other side, and only then its onClose is called. */
  close(): void;
}
