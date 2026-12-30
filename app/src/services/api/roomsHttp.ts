import {
  ApiError,
  type ClientMessage,
  type EventStatus,
  type PoolCount,
  type RoomConnection,
  type RoomInfo,
  type RoomListener,
  type RoomLookup,
  type RoomOptions,
  type RoomsApi,
  type ServerMessage,
} from './contracts';
import { addCanShow, API_URL, getAccessToken, request } from './http';

/** The socket address for a room: the API's own address with ws:// or wss://. */
export function roomSocketUrl(base: string, code: string): string {
  const url = new URL(`/v1/rooms/${encodeURIComponent(code)}/live`, base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  addCanShow(url);
  return url.toString();
}

/** After one of these the server ended the connection on purpose, so the app must not reconnect. */
function endsConnection(m: ServerMessage): boolean {
  return m.type === 'closed' || m.type === 'kicked' || (m.type === 'error' && ['room_not_found', 'room_full', 'room_started', 'kicked'].includes(m.code));
}

/** The real Live Room endpoints (docs/social-api-contract.md §4). */
export const httpRooms: RoomsApi = {
  create: (choice) => request<RoomInfo>('POST', '/v1/rooms', choice ? { body: choice } : {}),
  options: () => request<RoomOptions>('GET', '/v1/rooms/options'),
  poolCount: (pools) => request<PoolCount>('GET', `/v1/rooms/pool-count?pools=${pools.join(',')}`),

  async lookup(code) {
    try {
      return { ok: true, room: await request<RoomInfo>('GET', `/v1/rooms/${encodeURIComponent(code)}`) } satisfies RoomLookup;
    } catch (err) {
      // A refused lookup is a 404 (no such room), 409 (full or started) or 410 (closed). The code says which.
      if (err instanceof ApiError && [404, 409, 410].includes(err.status)) {
        const reason = err.status === 404 ? 'not_found' : err.status === 410 ? 'closed' : err.code;
        return { ok: false, reason: reason as Extract<RoomLookup, { ok: false }>['reason'] };
      }
      throw err;
    }
  },

  async event() {
    try {
      return await request<EventStatus>('GET', '/v1/event-room');
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return { on: false, room: null, canJoin: false }; // a server from before events
      throw err;
    }
  },

  connect(code, listener: RoomListener): RoomConnection {
    if (!API_URL) throw new ApiError(0, 'no_server', 'No server is configured.');
    const socket = new WebSocket(roomSocketUrl(API_URL, code));
    let done = false;
    let serverEnded = false;

    socket.onopen = () => listener.onOpen?.();
    socket.onmessage = (event) => {
      if (done) return;
      let message: ServerMessage;
      try {
        message = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return; // Not ours. Ignore it.
      }
      if (endsConnection(message)) serverEnded = true;
      listener.onMessage(message);
    };
    socket.onclose = () => {
      if (done) return;
      done = true;
      listener.onClose({ clean: serverEnded });
    };
    socket.onerror = () => {
      // The close event follows and carries the outcome.
    };

    return {
      send(message: ClientMessage) {
        if (socket.readyState !== 1) return;
        // The token goes in the first message, never in the URL, where it would end up in logs.
        socket.send(JSON.stringify(message.type === 'join' ? { ...message, token: message.token ?? getAccessToken() ?? undefined } : message));
      },
      close() {
        done = true;
        socket.close();
      },
    };
  },
};
