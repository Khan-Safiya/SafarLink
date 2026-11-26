import type { Server } from 'socket.io';

/** Pushes an event to every socket in a room. REST handlers emit after a successful write; clients never broadcast. */
export type Emitter = (room: string, event: string, payload: unknown) => void;

export const noopEmitter: Emitter = () => {};

export const socketEmitter = (io: Server): Emitter => (room, event, payload) => {
    io.to(room).emit(event, payload);
};
