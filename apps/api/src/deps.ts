import type { EgressClient, RoomServiceClient } from 'livekit-server-sdk';
import type { Pool } from 'pg';
import type { StoredObject } from './storage.js';

/** Everything the API talks to. Tests replace all but the database with fakes. */
export type Deps = {
  db: Pool;
  rooms: Pick<RoomServiceClient, 'listRooms' | 'listParticipants' | 'updateRoomMetadata'>;
  egress: Pick<EgressClient, 'startRoomCompositeEgress' | 'stopEgress' | 'listEgress'>;
  getObject: (key: string) => Promise<StoredObject | null>;
  /** Must do nothing when the recording is already queued. */
  enqueueTranscode: (recordingId: string) => Promise<unknown>;
};
