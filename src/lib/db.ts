import Dexie, { type EntityTable } from "dexie";
import type {
  Board,
  Task,
  Op,
  Trust,
  Comment,
  Approval,
  Reaction,
  Block,
  Notification,
  FilterView,
} from "./types.js";

type SkyboardDb = Dexie & {
  boards: EntityTable<Board, "id">;
  tasks: EntityTable<Task, "id">;
  ops: EntityTable<Op, "id">;
  trusts: EntityTable<Trust, "id">;
  comments: EntityTable<Comment, "id">;
  approvals: EntityTable<Approval, "id">;
  reactions: EntityTable<Reaction, "id">;
  blocks: EntityTable<Block, "id">;
  notifications: EntityTable<Notification, "id">;
  filterViews: EntityTable<FilterView, "id">;
};

type LocalChangeListener = (
  tableName: string,
  row: { did?: string; rkey?: string },
) => void;
let localChangeListener: LocalChangeListener | null = null;

/**
 * Hear about every row deleted or marked as pending. Hooks belong to one Dexie
 * instance and signing in opens another, so they are attached in `createDb`.
 */
export function onLocalChange(listener: LocalChangeListener): void {
  localChangeListener = listener;
}

function createDb(name: string): SkyboardDb {
  const d = new Dexie(name) as SkyboardDb;

  d.version(1).stores({
    boards: "++id, rkey, did, syncStatus",
    tasks: "++id, rkey, did, columnId, boardUri, order, syncStatus",
  });

  d.version(2).stores({
    boards: "++id, rkey, did, syncStatus",
    tasks: "++id, rkey, did, columnId, boardUri, order, syncStatus, [did+rkey]",
    ops: "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
    trusts:
      "++id, rkey, did, trustedDid, boardUri, syncStatus, [did+boardUri+trustedDid]",
    knownParticipants: "++id, did, boardUri, [did+boardUri]",
  });

  d.version(3).stores({
    boards: "++id, rkey, did, syncStatus",
    tasks: "++id, rkey, did, columnId, boardUri, order, syncStatus, [did+rkey]",
    ops: "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
    trusts:
      "++id, rkey, did, trustedDid, boardUri, syncStatus, [did+boardUri+trustedDid], [did+rkey]",
    knownParticipants: "++id, did, boardUri, [did+boardUri]",
  });

  d.version(4).stores({
    boards: "++id, rkey, did, syncStatus",
    tasks: "++id, rkey, did, columnId, boardUri, order, syncStatus, [did+rkey]",
    ops: "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
    trusts:
      "++id, rkey, did, trustedDid, boardUri, syncStatus, [did+boardUri+trustedDid], [did+rkey]",
    comments:
      "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
    knownParticipants: "++id, did, boardUri, [did+boardUri]",
  });

  d.version(5)
    .stores({
      boards: "++id, rkey, did, syncStatus",
      tasks:
        "++id, rkey, did, columnId, boardUri, order, syncStatus, [did+rkey]",
      ops: "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
      trusts:
        "++id, rkey, did, trustedDid, boardUri, syncStatus, [did+boardUri+trustedDid], [did+rkey]",
      comments:
        "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
      approvals: "++id, rkey, did, targetUri, boardUri, syncStatus, [did+rkey]",
      knownParticipants: "++id, did, boardUri, [did+boardUri]",
    })
    .upgrade((tx) => {
      // Migrate old permissions to the new open/closed model.
      // If any rule had "anyone" scope → set open: true.
      // Then remove the old permissions field.
      return tx
        .table("boards")
        .toCollection()
        .modify((board: Record<string, unknown>) => {
          if (board.permissions && !board.open) {
            const perms = board.permissions as {
              rules?: Array<{ scope?: string }>;
            };
            const hadAnyone = perms.rules?.some((r) => r.scope === "anyone");
            if (hadAnyone) {
              board.open = true;
              board.syncStatus = "pending";
            }
          }
          delete board.permissions;
        });
    });

  d.version(6).stores({
    boards: "++id, rkey, did, syncStatus",
    tasks: "++id, rkey, did, columnId, boardUri, order, syncStatus, [did+rkey]",
    ops: "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
    trusts:
      "++id, rkey, did, trustedDid, boardUri, syncStatus, [did+boardUri+trustedDid], [did+rkey]",
    comments:
      "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
    approvals: "++id, rkey, did, targetUri, boardUri, syncStatus, [did+rkey]",
    blocks: "++id, did, blockedDid, boardUri, [did+boardUri+blockedDid]",
    knownParticipants: "++id, did, boardUri, [did+boardUri]",
  });

  d.version(7).stores({
    boards: "++id, rkey, did, syncStatus",
    tasks:
      "++id, rkey, did, columnId, boardUri, order, syncStatus, [did+rkey], createdAt",
    ops: "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
    trusts:
      "++id, rkey, did, trustedDid, boardUri, syncStatus, [did+boardUri+trustedDid], [did+rkey]",
    comments:
      "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
    approvals: "++id, rkey, did, targetUri, boardUri, syncStatus, [did+rkey]",
    blocks: "++id, did, blockedDid, boardUri, [did+boardUri+blockedDid]",
    knownParticipants: "++id, did, boardUri, [did+boardUri]",
    notifications:
      "++id, type, boardUri, read, createdAt, dedupeKey, [read+createdAt]",
  });

  d.version(8).stores({
    boards: "++id, rkey, did, syncStatus",
    tasks:
      "++id, rkey, did, columnId, boardUri, order, syncStatus, [did+rkey], createdAt",
    ops: "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
    trusts:
      "++id, rkey, did, trustedDid, boardUri, syncStatus, [did+boardUri+trustedDid], [did+rkey]",
    comments:
      "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
    approvals: "++id, rkey, did, targetUri, boardUri, syncStatus, [did+rkey]",
    reactions:
      "++id, rkey, did, targetTaskUri, boardUri, emoji, syncStatus, [did+rkey], [did+targetTaskUri+emoji]",
    blocks: "++id, did, blockedDid, boardUri, [did+boardUri+blockedDid]",
    knownParticipants: "++id, did, boardUri, [did+boardUri]",
    notifications:
      "++id, type, boardUri, read, createdAt, dedupeKey, [read+createdAt]",
  });

  d.version(9).stores({
    boards: "++id, rkey, did, syncStatus",
    tasks:
      "++id, rkey, did, columnId, boardUri, order, syncStatus, [did+rkey], createdAt",
    ops: "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
    trusts:
      "++id, rkey, did, trustedDid, boardUri, syncStatus, [did+boardUri+trustedDid], [did+rkey]",
    comments:
      "++id, rkey, did, targetTaskUri, boardUri, createdAt, syncStatus, [did+rkey]",
    approvals: "++id, rkey, did, targetUri, boardUri, syncStatus, [did+rkey]",
    reactions:
      "++id, rkey, did, targetTaskUri, boardUri, emoji, syncStatus, [did+rkey], [did+targetTaskUri+emoji]",
    blocks: "++id, did, blockedDid, boardUri, [did+boardUri+blockedDid]",
    knownParticipants: "++id, did, boardUri, [did+boardUri]",
    notifications:
      "++id, type, boardUri, read, createdAt, dedupeKey, [read+createdAt]",
    filterViews: "++id, boardUri",
  });

  // Drop the knownParticipants table (no longer needed with the appview)
  d.version(10).stores({
    knownParticipants: null,
  });

  // Add archived index to boards for archive/leave feature
  d.version(11).stores({
    boards: "++id, rkey, did, syncStatus, archived",
  });

  for (const table of d.tables) {
    table.hook("deleting", (_key, row) => {
      localChangeListener?.(table.name, row);
    });
    table.hook("updating", (changes, _key, row) => {
      if ((changes as { syncStatus?: string }).syncStatus === "pending") {
        localChangeListener?.(table.name, row);
      }
    });
  }

  return d;
}

// eslint-disable-next-line import/no-mutable-exports
export let db: SkyboardDb = createDb("skyboard");

/**
 * Fill a new database from the one used before private boards existed.
 *
 * The old name is retired, not reused, because a tab still running an older
 * bundle would push any pending row it finds, private ones included, to the
 * user's public repo. Such a tab keeps the old database, which never holds a
 * private row. (Dexie reopens after a version bump, so that can't stop it.)
 */
async function copyLegacyDb(legacyName: string, next: SkyboardDb) {
  if (await Dexie.exists(next.name)) return;
  if (!(await Dexie.exists(legacyName))) return;
  const legacy = createDb(legacyName);
  const rows = new Map<string, unknown[]>();
  try {
    for (const table of legacy.tables) {
      rows.set(table.name, await table.toArray());
    }
  } finally {
    legacy.close();
  }
  // Runs in the transaction that creates the database, so it can't half-finish
  next.on("populate", async (tx) => {
    for (const [name, items] of rows) await tx.table(name).bulkAdd(items);
  });
}

export async function openDb(did: string): Promise<void> {
  if (db.isOpen()) {
    db.close();
  }
  const next = createDb(`skyboard-v2-${did}`);
  await copyLegacyDb(`skyboard-${did}`, next);
  db = next;
  await db.open();
}

export async function closeDb(): Promise<void> {
  if (db.isOpen()) {
    db.close();
  }
  db = createDb("skyboard");
}
