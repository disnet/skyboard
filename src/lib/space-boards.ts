/**
 * Private board reads.
 *
 * A private board is an atproto space. The space host (the owner's PDS) says
 * which members have written to it, and each member's records come from their
 * own PDS. `@atproto/lex-space` handles credentials and verifies the records.
 *
 * Neither Constellation nor Jetstream carries spaces, and a browser can't
 * receive a space's push notifications, so boards are polled. A poll asks the
 * host which repos changed since the last one, then pulls only those changes.
 */

import type { Agent } from "@atproto/api";
import type { SpaceClient, SpaceReader } from "@atproto/lex-space";
import { db } from "./db.js";
import {
  BOARD_COLLECTION,
  BOARD_SPACE_TYPE,
  parsePrivateBoardUri,
  spaceOf,
  boardUriOf,
  type BoardRef,
} from "./tid.js";
import {
  applyBoardSnapshot,
  beginSnapshot,
  endSnapshot,
  localBoardFootprint,
  type RawRecord,
} from "./board-store.js";
import { removeLocalBoard } from "./board-actions.js";
import { validateRecord } from "./record-schemas.js";
import { isMissingPermission, listPrivateBoards } from "./space-api.js";

export type PrivateLoadResult =
  | "ok"
  /** Deleted, or the user isn't a member. Hosts don't say which. */
  | "no-access"
  /** The session predates private boards; signing in again fixes it. */
  | "no-permission"
  | "failed";

type Did = `did:${string}:${string}`;
type RepoHead = SpaceReader.RepoHead;
type Cid = SpaceReader.RepoRecord["cid"];

/** What we last read from one member's repo, for pulling only what's new. */
interface RepoCopy {
  head: RepoHead;
  cids: Map<string, Cid>;
}

interface Session {
  agent: Agent;
  client: SpaceClient;
  repos: Map<string, RepoCopy>;
  /** Repos whose last pull failed. */
  retry: Set<string>;
  /** Space revision seen so far. Unset until a full load succeeds. */
  cursor?: string;
  syncedAt: number;
  inFlight?: Promise<PrivateLoadResult>;
}

/** Hosts forget removed members after 72 hours; start over well before that. */
const MAX_CURSOR_AGE_MS = 60 * 60 * 1000;

/** One host that never answers must not hold up the rest of the board. */
const REQUEST_TIMEOUT_MS = 30_000;

const sessions = new Map<string, Session>();

async function openSession(agent: Agent, boardUri: string): Promise<Session> {
  const existing = sessions.get(boardUri);
  if (existing?.agent === agent) return existing;

  // Loaded on demand: only private boards need the crypto it brings along
  const [{ SpaceClient }, { space }] = await Promise.all([
    import("@atproto/lex-space"),
    import("@atproto/lex-schema"),
  ]);
  const client = SpaceClient.openSpace(
    // No typed collections: records go through `validateRecord` like any other
    space("tid", BOARD_SPACE_TYPE, []),
    spaceOf(
      boardUri,
    ) as `at:space/${Did}/${string}.${string}.${string}/${string}`,
    {
      agent: {
        did: agent.assertDid as Did,
        fetchHandler: (path, init) => agent.fetchHandler(path, init),
      },
    },
  );
  const opened = sessions.get(boardUri);
  if (opened?.agent === agent) return opened;
  const session: Session = {
    agent,
    client,
    repos: new Map(),
    retry: new Set(),
    syncedAt: 0,
  };
  sessions.set(boardUri, session);
  return session;
}

/**
 * Bring a private board up to date in Dexie: in full the first time, then only
 * what changed. Concurrent calls for one board share a single run.
 */
export async function loadPrivateBoard(
  agent: Agent,
  ref: BoardRef,
): Promise<PrivateLoadResult> {
  try {
    const session = await openSession(agent, ref.uri);
    session.inFlight ??= sync(session, ref).finally(() => {
      session.inFlight = undefined;
    });
    return await session.inFlight;
  } catch (err) {
    const code = (err as { error?: string })?.error;
    if (code === "SpaceDeleted" || code === "SpaceNotFound") {
      sessions.delete(ref.uri);
      // The owner always has access, so for them "not found" is not a removal
      if (code === "SpaceDeleted" || ref.ownerDid !== agent.did) {
        await removeLocalBoard(ref.uri);
      }
      return "no-access";
    }
    if (isMissingPermission(err)) return "no-permission";
    console.error(`Failed to load ${ref.uri}:`, err);
    return "failed";
  }
}

async function sync(
  session: Session,
  ref: BoardRef,
): Promise<PrivateLoadResult> {
  const { client } = session;
  const database = db;
  const me = client.did as string;
  if (!(await findLocalBoard(ref))) {
    // First load, or the local copy was deleted since: nothing to build on
    session.repos.clear();
    session.cursor = undefined;
  }
  const full =
    !session.cursor || Date.now() - session.syncedAt > MAX_CURSOR_AGE_MS;
  const startedAt = beginSnapshot();
  try {
    const syncedAt = Date.now();
    let cursor = full ? undefined : session.cursor;
    const changed = new Set<string>(full ? [ref.ownerDid, me] : session.retry);
    const removed = new Set<string>();
    for await (const entry of client.writers({
      cursor,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })) {
      const isRemoval = entry.$type === "com.atproto.space.defs#repoRemoved";
      (isRemoval ? removed : changed).add(entry.repo);
      (isRemoval ? changed : removed).delete(entry.repo);
      if (!cursor || entry.spaceRev > cursor) cursor = entry.spaceRev;
    }
    if (!full && !changed.size && !removed.size) {
      session.syncedAt = syncedAt;
      return "ok";
    }

    const local = await localBoardFootprint(ref.uri);
    if (full) {
      for (const did of local.dids) if (!changed.has(did)) removed.add(did);
    }

    const records = new Map<string, RawRecord[]>();
    const missing = new Map<string, Set<string>>();
    const copies = new Map<string, RepoCopy | null>();
    const failed = new Set<string>();

    /** Mark the local rows of `did` that `keep` doesn't list as gone. */
    const dropRows = (did: string, keep?: Map<string, Cid>) => {
      for (const [collection, ids] of local.rows) {
        for (const id of ids) {
          const [rowDid, rkey] = id.split("\0");
          if (rowDid !== did || keep?.has(`${collection}/${rkey}`)) continue;
          addTo(missing, collection, id);
        }
      }
    };

    await Promise.all(
      [...changed].map(async (did) => {
        const known = session.repos.get(did);
        const pulled = await client
          .pullRepo({
            repo: did as Did,
            head: known?.head,
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            lookup: (collection, rkey) =>
              known?.cids.get(`${collection}/${rkey}`),
          })
          .catch((err: unknown) => {
            console.warn(`Could not read ${did} on ${ref.uri}:`, err);
            failed.add(did);
            return null;
          });
        if (!pulled) return;
        if (pulled.type === "empty") {
          copies.set(did, null);
          dropRows(did);
          return;
        }

        const cids = new Map(pulled.type === "changes" ? known?.cids : []);
        const items =
          pulled.type === "changes" ? pulled.changes : pulled.records;
        for (const { collection, rkey, cid, record } of items) {
          if (!cid) {
            cids.delete(`${collection}/${rkey}`);
            addTo(missing, collection, `${did}\0${rkey}`);
            continue;
          }
          cids.set(`${collection}/${rkey}`, cid);
          const value = record as Record<string, unknown>;
          if (collection !== BOARD_COLLECTION && value.boardUri !== ref.uri)
            continue;
          const list = records.get(collection) ?? [];
          records.set(collection, [...list, { did, rkey, value }]);
        }
        if (pulled.type === "snapshot") dropRows(did, cids);
        copies.set(did, { head: pulled.head, cids });
      }),
    );
    for (const did of removed) {
      copies.set(did, null);
      dropRows(did);
    }

    const board = records
      .get(BOARD_COLLECTION)
      ?.find((r) => r.did === ref.ownerDid && r.rkey === ref.rkey);
    if (board && !validateRecord(BOARD_COLLECTION, board.value)) {
      console.warn(`${ref.uri} is not a valid board record`);
      return "failed";
    }
    // Without the board there is nothing to hang its cards on
    if (!board && !(await findLocalBoard(ref))) return "failed";

    // Signed out meanwhile: `db` is no longer this user's database
    if (db !== database) return "failed";

    await applyBoardSnapshot(ref.ownerDid, ref.rkey, ref.uri, {
      boardValue: board?.value,
      records,
      missing,
      pruneCandidates: local.rows,
      startedAt,
    });

    // Only now is this state reflected in Dexie
    for (const [did, copy] of copies) {
      if (copy) session.repos.set(did, copy);
      else session.repos.delete(did);
    }
    session.retry = failed;
    session.cursor = cursor;
    session.syncedAt = syncedAt;
    return "ok";
  } finally {
    endSnapshot(startedAt);
  }
}

function addTo(map: Map<string, Set<string>>, key: string, value: string) {
  const set = map.get(key);
  if (set) set.add(value);
  else map.set(key, new Set([value]));
}

function findLocalBoard(ref: BoardRef) {
  return db.boards
    .where("rkey")
    .equals(ref.rkey)
    .filter((b) => boardUriOf(b) === ref.uri)
    .first();
}

/** Refresh every private board held locally. */
export async function refreshPrivateBoards(agent: Agent): Promise<void> {
  const boards = await db.boards.filter((b) => !!b.private).toArray();
  await Promise.all(
    boards.map((b) =>
      loadPrivateBoard(agent, parsePrivateBoardUri(boardUriOf(b))!),
    ),
  );
}

/**
 * Load the private boards the user owns or joined on another device. Boards
 * already held are left to `refreshPrivateBoards`: loading one here would bring
 * it back if the user left or deleted it since it was listed.
 */
export async function discoverPrivateBoards(
  agent: Agent,
  userDid: string,
): Promise<void> {
  const held = await db.boards.filter((b) => !!b.private).toArray();
  const heldUris = new Set(held.map(boardUriOf));
  let refs: BoardRef[];
  try {
    refs = await listPrivateBoards(agent, userDid);
  } catch (err) {
    // Expected on hosts without spaces, and sessions without the permission
    console.warn("Could not list private boards:", err);
    return;
  }
  await Promise.all(
    refs
      .filter((ref) => !heldUris.has(ref.uri))
      .map((ref) => loadPrivateBoard(agent, ref)),
  );
}
