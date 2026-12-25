/**
 * Calls to the user's own PDS for private boards, each of which is an atproto
 * space (https://atproto.com/specs/space). Reading other members' records
 * needs space credentials, and lives in `space-boards.ts`.
 */

import type { Agent } from "@atproto/api";
import {
  BOARD_SPACE_TYPE,
  TRUST_COLLECTION,
  buildSpaceUri,
  parsePrivateBoardUri,
  spaceOf,
  type BoardRef,
} from "./tid.js";

export class SpaceApiError extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    message: string,
  ) {
    super(message);
    this.name = "SpaceApiError";
  }
}

async function call<T>(
  agent: Agent,
  nsid: string,
  input: { params?: Record<string, string>; body?: unknown },
): Promise<T> {
  const query = input.params ? `?${new URLSearchParams(input.params)}` : "";
  const res = await agent.fetchHandler(
    `/xrpc/${nsid}${query}`,
    input.body === undefined
      ? { method: "GET" }
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input.body),
        },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new SpaceApiError(
      res.status,
      data.error ?? "",
      data.message ?? `${nsid} failed (${res.status})`,
    );
  }
  return data as T;
}

/** The session predates private boards, so it lacks the `space:` permission. */
export function isMissingPermission(err: unknown): boolean {
  return (err as { status?: number })?.status === 403;
}

/** What to tell the user when an action on a private board fails. */
export function describeSpaceError(err: unknown): string {
  if (isMissingPermission(err)) {
    return "Skyboard needs permission to use private boards. Sign out and back in to grant it.";
  }
  const status = (err as { status?: number })?.status;
  if (status === 404 || status === 501) {
    return "Your account's host doesn't support private boards yet.";
  }
  return "Something went wrong. Check your connection and try again.";
}

// --- the space itself ---

/** Create the space for a new private board. Only its owner is a member. */
export async function createBoardSpace(
  agent: Agent,
  rkey: string,
): Promise<void> {
  await call(agent, "com.atproto.space.createSpace", {
    body: {
      spaceType: BOARD_SPACE_TYPE,
      skey: rkey,
      policy: { $type: "com.atproto.memberspace.policy" },
    },
  });
}

/** Delete a private board's space, which ends every member's access to it. */
export async function deleteBoardSpace(
  agent: Agent,
  ownerDid: string,
  rkey: string,
): Promise<void> {
  try {
    await call(agent, "com.atproto.space.deleteSpace", {
      body: { space: buildSpaceUri(ownerDid, rkey) },
    });
  } catch (err) {
    const code = (err as SpaceApiError).error;
    if (code !== "SpaceNotFound" && code !== "SpaceDeleted") throw err;
  }
}

// --- members ---

export async function listBoardMembers(
  agent: Agent,
  boardUri: string,
): Promise<string[]> {
  const dids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await call<{
      members: Array<{ did: string }>;
      cursor?: string;
    }>(agent, "com.atproto.memberspace.listMembers", {
      params: { space: spaceOf(boardUri)!, ...(cursor ? { cursor } : {}) },
    });
    dids.push(...page.members.map((m) => m.did));
    cursor = page.cursor;
  } while (cursor);
  return dids;
}

export async function addBoardMember(
  agent: Agent,
  boardUri: string,
  did: string,
): Promise<void> {
  await call(agent, "com.atproto.memberspace.putMembers", {
    body: {
      space: spaceOf(boardUri),
      members: [{ did, read: true, write: true }],
    },
  });
}

export async function removeBoardMember(
  agent: Agent,
  boardUri: string,
  did: string,
): Promise<void> {
  await call(agent, "com.atproto.memberspace.removeMembers", {
    body: { space: spaceOf(boardUri), dids: [did] },
  });
}

// --- the user's own records ---

/**
 * Write a record to the user's repo: their repo in the board's space if the
 * board is private, their public repo otherwise. Every board write goes through
 * here or `deleteBoardRecord`, so a private record can't end up in public.
 */
export async function putBoardRecord(
  agent: Agent,
  did: string,
  boardUri: string,
  collection: string,
  rkey: string,
  record: object,
): Promise<void> {
  const space = spaceOf(boardUri);
  if (space) {
    await call(agent, "com.atproto.space.putRecord", {
      body: { space, repo: did, collection, rkey, record, validate: false },
    });
    return;
  }
  await agent.com.atproto.repo.putRecord({
    repo: did,
    collection,
    rkey,
    record: record as Record<string, unknown>,
    validate: false,
  });
}

export async function deleteBoardRecord(
  agent: Agent,
  did: string,
  boardUri: string,
  collection: string,
  rkey: string,
): Promise<void> {
  const space = spaceOf(boardUri);
  if (space) {
    await call(agent, "com.atproto.space.deleteRecord", {
      body: { space, repo: did, collection, rkey },
    });
    return;
  }
  await agent.com.atproto.repo.deleteRecord({ repo: did, collection, rkey });
}

async function listTrustRkeys(
  agent: Agent,
  userDid: string,
  boardUri: string,
): Promise<string[]> {
  const { records } = await call<{ records: Array<{ rkey: string }> }>(
    agent,
    "com.atproto.space.listRecords",
    {
      params: {
        space: spaceOf(boardUri)!,
        repo: userDid,
        collection: TRUST_COLLECTION,
        limit: "100",
      },
    },
  );
  return records.map((r) => r.rkey);
}

/**
 * Undo joining a private board. Being removed and added back leaves more trust
 * records than the one held locally, and any left over would rejoin the board.
 */
export async function leavePrivateBoard(
  agent: Agent,
  userDid: string,
  boardUri: string,
): Promise<void> {
  for (const rkey of await listTrustRkeys(agent, userDid, boardUri)) {
    await deleteBoardRecord(agent, userDid, boardUri, TRUST_COLLECTION, rkey);
  }
}

/**
 * The private boards the user owns or has joined. Joining writes a trust
 * record, as on public boards, and leaving deletes it.
 */
export async function listPrivateBoards(
  agent: Agent,
  userDid: string,
): Promise<BoardRef[]> {
  const refs: BoardRef[] = [];
  let cursor: string | undefined;
  do {
    const page = await call<{
      spaces: Array<{ space: string }>;
      cursor?: string;
    }>(agent, "com.atproto.space.listSpaces", {
      params: { spaceType: BOARD_SPACE_TYPE, ...(cursor ? { cursor } : {}) },
    });
    for (const { space } of page.spaces) {
      const ref = parsePrivateBoardUri(space);
      if (ref) refs.push(ref);
    }
    cursor = page.cursor;
  } while (cursor);

  const joined = await Promise.all(
    refs.map(async (ref) => {
      if (ref.ownerDid === userDid) return true;
      try {
        return (await listTrustRkeys(agent, userDid, ref.uri)).length > 0;
      } catch (err) {
        console.warn(`Could not check membership of ${ref.uri}:`, err);
        return false;
      }
    }),
  );
  return refs.filter((_, i) => joined[i]);
}
